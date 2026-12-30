import { env } from "../../config/env.js";
import type { InvoiceSubmissionPayload } from "../../schemas/invoice.schema.js";
import { buildTransactionTypeCode, CREDIT_NOTE_REASON_CODES } from "../../schemas/invoice.schema.js";

export interface AigentrixResult {
    success: boolean;
    data?: unknown;
    error?: unknown;
}

export interface AigentrixRequestOptions {
    apiKey?: string;
    companyId?: number;
}

type ResolvedAigentrixRequestOptions = {
    apiKey: string;
    companyId?: number;
};

type AigentrixValidationResponse = {
    failedCount?: number;
    results?: Array<{
        valid?: boolean;
    }>;
};

type AigentrixProviderResponse = {
    success?: boolean;
};

const buildUrl = (path: string): string => {
    return new URL(path, env.AIGENTRIX_BASE_URL).toString();
};

const parseResponse = (responseText: string): unknown => {
    try {
        return JSON.parse(responseText) as unknown;
    } catch {
        return responseText;
    }
};

const getRequiredApiKey = (value: string | undefined): string => {
    if (!value?.trim()) {
        throw new Error("Aigentrix API key is not configured");
    }

    return value.trim();
};

export const resolveAigentrixRequestOptions = (
    options: AigentrixRequestOptions = {},
): ResolvedAigentrixRequestOptions => ({
    apiKey: getRequiredApiKey(options.apiKey),
    companyId: options.companyId,
});

// A global Aigentrix API key is refused (400 companyId.required) unless the request names the company.
const getAigentrixHeaders = (options: ResolvedAigentrixRequestOptions): Record<string, string> => ({
    "Content-Type": "application/json",
    "X-API-KEY": options.apiKey,
    ...(options.companyId ? { "X-Company-Id": String(options.companyId) } : {}),
});

const hasValidationFailure = (data: unknown): boolean => {
    if (typeof data !== "object" || data === null) {
        return false;
    }

    const validationResponse = data as AigentrixValidationResponse;
    return Boolean(
        validationResponse.failedCount && validationResponse.failedCount > 0
        || validationResponse.results?.some((result) => result.valid === false)
    );
};

const hasProviderFailure = (data: unknown): boolean => {
    if (typeof data !== "object" || data === null) {
        return false;
    }

    return (data as AigentrixProviderResponse).success === false;
};

const EXTENDED_HEADER_FIELDS = [
    "transactionTypeFlags",
    "transactionTypeCode",
    "creditNoteReason",
    "precedingInvoices",
    "taxPointDate",
    "taxSubtotals",
] as const;

const EXTENDED_LINE_FIELDS = [
    "itemDescription",
    "sellerItemId",
    "itemTypeGoodsServices",
    "batchNumber",
    "vatExemptReason",
] as const;

type AigentrixRequestBody = Omit<Partial<InvoiceSubmissionPayload>, "invoiceTransactionType" | "lines"> & {
    invoiceTransactionType?: number | string;
    lines?: Array<Record<string, unknown>>;
};

/**
 * Aigentrix line shape. A reverse-charge line cannot pass without its AE-GoodsType code
 * (BTAE-09, ibr-166-ae → Aigentrix `rcmCode`) and its GTIN (IBT-157, ibr-174-ae →
 * Aigentrix `itemStandardId`; Aigentrix sets scheme 0160 itself). Both field names were
 * confirmed against Aigentrix validation, so AE lines carry them whatever
 * AIGENTRIX_SEND_EXTENDED_FIELDS says.
 */
const toAigentrixLine = (
    line: InvoiceSubmissionPayload["lines"][number],
    sendExtendedFields: boolean,
): Record<string, unknown> => {
    const { rcmGoodsTypeCode, itemStandardId, ...providerLine } = line;
    if (!sendExtendedFields) {
        EXTENDED_LINE_FIELDS.forEach((field) => delete providerLine[field]);
    }
    const sendStandardId = Boolean(itemStandardId) && (sendExtendedFields || line.taxCategory === "AE");
    return {
        ...providerLine,
        ...(rcmGoodsTypeCode ? { rcmCode: rcmGoodsTypeCode } : {}),
        ...(sendStandardId ? { itemStandardId } : {}),
    };
};

/**
 * Produces the exact invoice object sent to Aigentrix. Keeping this separate
 * also lets the submission service retain the matching XML representation.
 *
 * Extended PINT AE fields are stored on every submission but stripped here unless
 * AIGENTRIX_SEND_EXTENDED_FIELDS is on, so the default request is unchanged.
 */
export const buildAigentrixInvoiceRequestBody = (
    payload: InvoiceSubmissionPayload,
    sendExtendedFields: boolean = env.AIGENTRIX_SEND_EXTENDED_FIELDS,
): AigentrixRequestBody => {
    const isCreditNote = payload.invoiceTypeCode === env.AIGENTRIX_INVOICE_CREDITNOTE_CODE;
    const isExport = payload.transactionTypeFlags?.export === true;
    const requestBody: AigentrixRequestBody = { ...payload };

    delete requestBody.organizationId;
    delete requestBody.creditNoteReasonCode;
    requestBody.invoiceTypeCode = payload.invoiceTypeCode;
    requestBody.status = env.AIGENTRIX_INVOICE_STATUS;
    // ibr-154-ae: BTAE-02 is always the eight-position code; a bare 0 no longer passes.
    // The export position is sent either way: the export buyer endpoint needs it.
    requestBody.invoiceTransactionType = sendExtendedFields
        ? payload.transactionTypeCode
        : buildTransactionTypeCode({ export: isExport });

    // An export buyer not registered on Peppol gets the default export participant ID.
    if (isExport && !payload.customerParticipantId?.trim()) {
        requestBody.customerParticipantId = env.AIGENTRIX_EXPORT_BUYER_PARTICIPANT_ID;
    }

    if (isCreditNote) {
        delete requestBody.payments;
        requestBody.creditNoteReasonCode = sendExtendedFields && payload.creditNoteReason
            ? CREDIT_NOTE_REASON_CODES[payload.creditNoteReason]
            : "VD";
    }

    // Business-level inputs: the code fields above carry them to Aigentrix.
    delete requestBody.transactionTypeFlags;
    delete requestBody.transactionTypeCode;
    delete requestBody.creditNoteReason;

    requestBody.lines = payload.lines.map((line) => toAigentrixLine(line, sendExtendedFields));

    if (!sendExtendedFields) {
        EXTENDED_HEADER_FIELDS.forEach((field) => delete requestBody[field]);
        return requestBody;
    }

    // The buyer participant ID is never omitted: fall back to the predefined PINT AE
    // endpoint for a buyer not onboarded on Peppol (Implementation Guide §6.3).
    if (!requestBody.customerParticipantId?.trim()) {
        requestBody.customerParticipantId = env.AIGENTRIX_NOT_ONBOARDED_BUYER_PARTICIPANT_ID;
    }

    return requestBody;
};

const postToAigentrix = async (
    url: string,
    payload: InvoiceSubmissionPayload,
    shouldCheckValidationResult = false,
    shouldWrapPayloadInArray = false,
    requestOptions: AigentrixRequestOptions = {},
): Promise<AigentrixResult> => {
    const aigentrixOptions = resolveAigentrixRequestOptions(requestOptions);
    const requestBody = buildAigentrixInvoiceRequestBody(payload);

    const requestPayload = shouldWrapPayloadInArray ? [requestBody] : requestBody;

    const response = await fetch(url, {
        method: "POST",
        headers: getAigentrixHeaders(aigentrixOptions),
        body: JSON.stringify(requestPayload),
    });

    const responseText = await response.text();
    const data = parseResponse(responseText);

    if (hasProviderFailure(data) || (shouldCheckValidationResult && hasValidationFailure(data))) {
        return {
            success: false,
            error: data,
        };
    }

    return {
        success: true,
        data,
    };
};

export const validateInvoice = async (
    payload: InvoiceSubmissionPayload,
    requestOptions?: AigentrixRequestOptions,
): Promise<AigentrixResult> => {
    return postToAigentrix(buildUrl("/external/api/v1/eInvoiceEntry/validate"), payload, true, true, requestOptions);
};

export const createFullInvoice = async (
    payload: InvoiceSubmissionPayload,
    requestOptions?: AigentrixRequestOptions,
): Promise<AigentrixResult> => {
    return postToAigentrix(buildUrl("/external/api/v1/eInvoiceEntry/createFull"), payload, false, false, requestOptions);
};

export const getInboundInvoiceSummary = async (
    companyId: number,
    startDate: string,
    endDate: string,
    requestOptions: AigentrixRequestOptions,
): Promise<{ count: number; amount: number }> => {
    const url = new URL(buildUrl("/external/api/v1/eInvoiceEntry"));
    url.search = new URLSearchParams({
        companyId: String(companyId), startDate, endDate, type: env.TYPE_INBOUND,
    }).toString();
    const response = await fetch(url, {
        headers: getAigentrixHeaders(resolveAigentrixRequestOptions(requestOptions)),
        signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(`Inbound invoice request failed (${response.status})`);
    const data = await response.json() as {
        success?: boolean;
        meta?: { totalCount?: number; totalAmount?: number };
        einvoiceEntryResponseDTOS?: unknown;
        data?: unknown;
        error?: unknown;
    };
    const count = data.meta?.totalCount;
    const amount = data.meta?.totalAmount;
    const responseEntries = data.einvoiceEntryResponseDTOS ?? data.data;
    const isEmptyEntries = Array.isArray(responseEntries) && responseEntries.length === 0;
    const isEmptyNoDataResponse = (data.success === undefined || data.success === false)
        && data.error === undefined
        && data.meta === undefined
        && (responseEntries === undefined || responseEntries === null || isEmptyEntries);
    if ((isEmptyEntries || isEmptyNoDataResponse) && (count === undefined || amount === undefined)) {
        return { count: 0, amount: 0 };
    }

    if (data.success === false) {
        throw new Error("Inbound invoice response is missing valid totalCount or totalAmount");
    }

    if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0
        || typeof amount !== "number" || !Number.isFinite(amount)) {
        throw new Error("Inbound invoice response is missing valid totalCount or totalAmount");
    }

    return { count, amount };
};

export type AigentrixInboundInvoice = {
    id: number;
    userId?: number;
    companyId?: number;
    invoiceRef?: string;
    documentId?: string;
    issueDate?: string;
    invoiceTypeCode?: string;
    invoiceTransactionType?: string;
    sellerName?: string;
    buyerName?: string;
    status?: string;
    taxStatus?: string;
    sourceType?: boolean;
    quickbooksSynced?: boolean;
    odooSynced?: boolean;
    zohoSynced?: boolean;
    documentCurrencyCode?: string;
    paymentDueDate?: string;
    sellerVatTrn?: string;
    sellerVatScheme?: string;
    sellerRegisteredName?: string;
    sellerAddressLine1?: string;
    sellerCity?: string;
    sellerCountrySubdivision?: string;
    sellerCountryCode?: string;
    buyerVatTrn?: string;
    buyerVatScheme?: string;
    buyerRegisteredName?: string;
    buyerAddressLine1?: string;
    buyerCity?: string;
    buyerCountrySubdivision?: string;
    buyerCountryCode?: string;
    sellerElectronicAddressSchemeId?: string;
    buyerElectronicAddressSchemeId?: string;
    lineExtensionTotal?: number;
    taxAmount?: number;
    totalIncludingTax?: number;
    payableAmount?: number;
    type?: string;
    createdAt?: string;
    updatedAt?: string;
    createdBy?: string;
    apAutomation?: boolean;
    files?: unknown[];
    success?: boolean;
    lines?: AigentrixInboundInvoiceLine[];
    payments?: AigentrixInboundInvoicePayment[];
};

export type AigentrixInboundInvoiceLine = {
    id?: number;
    lineNumber?: number;
    itemName?: string;
    itemDescription?: string;
    quantity?: number;
    quantityUom?: string;
    unitPrice?: number;
    priceBaseQty?: number;
    priceBaseQtyUom?: string;
    lineNetAmount?: number;
    taxCategory?: string;
    taxRatePercent?: number;
    taxScheme?: string;
    lineTaxAmount?: number;
    inclVatAmount?: number;
    createdAt?: string;
    updatedAt?: string;
    createdBy?: string;
};

export type AigentrixInboundInvoicePayment = {
    id?: number;
    paymentMeansCode?: string;
    creditAccountIban?: string;
    bankBicSwift?: string;
    createdAt?: string;
    updatedAt?: string;
    createdBy?: string;
};

export type AigentrixInboundInvoicePage = {
    entries: AigentrixInboundInvoice[];
    totalCount: number;
    page: number;
    perPage: number;
};

export const getInboundInvoiceEntries = async (
    companyId: number,
    startDate: string,
    endDate: string,
    searchString: string,
    page: number,
    perPage: number,
    requestOptions: AigentrixRequestOptions,
): Promise<AigentrixInboundInvoicePage> => {
    const url = new URL(buildUrl("/external/api/v1/eInvoiceEntry"));
    url.search = new URLSearchParams({
        companyId: String(companyId),
        startDate,
        endDate,
        type: env.TYPE_INBOUND,
        searchString,
        page: String(page),
        perPage: String(perPage),
    }).toString();
    const response = await fetch(url, {
        headers: getAigentrixHeaders(resolveAigentrixRequestOptions(requestOptions)),
        signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(`Inbound invoice request failed (${response.status})`);

    const data = await response.json() as {
        success?: boolean;
        einvoiceEntryResponseDTOS?: AigentrixInboundInvoice[];
        data?: unknown;
        meta?: { totalCount?: number; page?: number; perPage?: number };
        error?: unknown;
    };
    const entries = data.einvoiceEntryResponseDTOS ?? (Array.isArray(data.data) ? data.data : undefined);
    const totalCount = data.meta?.totalCount;
    const isEmptyEntries = Array.isArray(entries) && entries.length === 0;
    const isEmptyNoDataResponse = (data.success === undefined || data.success === false)
        && data.error === undefined
        && data.meta === undefined
        && (entries === undefined || isEmptyEntries);
    if ((isEmptyEntries || isEmptyNoDataResponse) && (totalCount === undefined || !data.meta)) {
        return { entries: [], totalCount: 0, page, perPage };
    }

    if (data.success === false) {
        throw new Error("Inbound invoice response is missing valid entries or meta.totalCount");
    }

    if (!Array.isArray(entries) || !data.meta || typeof totalCount !== "number" || !Number.isSafeInteger(totalCount) || totalCount < 0) {
        throw new Error("Inbound invoice response is missing valid entries or meta.totalCount");
    }
    const responsePage = data.meta.page;
    const responsePerPage = data.meta.perPage;

    return {
        entries,
        totalCount,
        page: typeof responsePage === "number" && Number.isSafeInteger(responsePage) ? responsePage : page,
        perPage: typeof responsePerPage === "number" && Number.isSafeInteger(responsePerPage) && responsePerPage > 0
            ? responsePerPage
            : perPage,
    };
};

export const getInvoiceEntry = async (
    entryId: number,
    requestOptions?: AigentrixRequestOptions,
): Promise<AigentrixResult> => {
    const aigentrixOptions = resolveAigentrixRequestOptions(requestOptions);
    const response = await fetch(buildUrl(`/external/api/v1/eInvoiceEntry/${entryId}`), {
        method: "GET",
        headers: getAigentrixHeaders(aigentrixOptions),
    });

    const responseText = await response.text();
    const data = parseResponse(responseText);

    return {
        success: true,
        data,
    };
};

export const getInvoiceStatusTimeline = async (
    entryId: number,
    requestOptions?: AigentrixRequestOptions,
): Promise<AigentrixResult> => {
    const aigentrixOptions = resolveAigentrixRequestOptions(requestOptions);
    const statusTimelineUrl = buildUrl(
        `/external/api/v1/eInvoiceEntry/${entryId}/statusTimeline?type=${env.AIGENTRIX_STATUS_TIMELINE_TYPE}`
    );

    const response = await fetch(statusTimelineUrl, {
        method: "GET",
        headers: getAigentrixHeaders(aigentrixOptions),
    });

    const responseText = await response.text();
    const data = parseResponse(responseText);

    return {
        success: true,
        data,
    };
};
