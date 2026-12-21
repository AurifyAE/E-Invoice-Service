import { ZodError } from "zod";
import { SellerConfigModel } from "../../models/seller-config.model.js";
import {
    createSellerConfigSchema,
    organizationIdSchema,
    sellerVatTrnParamSchema,
    updateSellerConfigSchema,
} from "../../schemas/seller-config.schema.js";

export interface SellerConfigServiceResponse {
    statusCode: number;
    body: Record<string, unknown>;
}

const toSellerConfigResponse = (sellerConfig: {
    organizationId: string;
    sellerVatTrn: number;
    companyId: number;
    participantId: string;
    sellerLegalRegistrationId?: string;
    sellerLegalRegistrationType?: string;
    sellerLegalRegistrationAuthority?: string;
    creditAccountScheme?: string;
    creditAccountIban?: string;
    apiKey?: string;
}) => ({
    organizationId: sellerConfig.organizationId,
    sellerVatTrn: sellerConfig.sellerVatTrn,
    companyId: sellerConfig.companyId,
    participantId: sellerConfig.participantId,
    sellerLegalRegistrationId: sellerConfig.sellerLegalRegistrationId ?? "",
    sellerLegalRegistrationType: sellerConfig.sellerLegalRegistrationType ?? "",
    sellerLegalRegistrationAuthority: sellerConfig.sellerLegalRegistrationAuthority ?? "",
    creditAccountScheme: sellerConfig.creditAccountScheme ?? "",
    creditAccountIban: sellerConfig.creditAccountIban ?? "",
    apiKey: sellerConfig.apiKey ?? "",
    hasApiKey: Boolean(sellerConfig.apiKey),
});

const getValidationErrorResponse = (error: ZodError): SellerConfigServiceResponse => ({
    statusCode: 400,
    body: {
        success: false,
        error: {
            code: "VALIDATION_ERROR",
            message: "Seller configuration validation failed",
            details: error.issues,
        },
    },
});

const getDuplicateSellerVatTrnErrorResponse = (): SellerConfigServiceResponse => ({
    statusCode: 409,
    body: {
        success: false,
        error: {
            code: "SELLER_CONFIG_ALREADY_EXISTS",
            message: "Seller configuration already exists for sellerVatTrn",
            fields: ["sellerVatTrn"],
        },
    },
});

export const createSellerConfig = async (payload: unknown): Promise<SellerConfigServiceResponse> => {
    try {
        const parsedPayload = createSellerConfigSchema.parse(payload);
        const existingConfig = await SellerConfigModel.findOne({
            organizationId: parsedPayload.organizationId,
            sellerVatTrn: parsedPayload.sellerVatTrn,
        }).lean();

        if (existingConfig) {
            return getDuplicateSellerVatTrnErrorResponse();
        }

        const sellerConfig = await SellerConfigModel.create(parsedPayload);

        return {
            statusCode: 200,
            body: {
                success: true,
                message: "Seller configuration created successfully",
                data: toSellerConfigResponse(sellerConfig),
            },
        };
    } catch (error) {
        if (error instanceof ZodError) {
            return getValidationErrorResponse(error);
        }

        // A unique index refused the row: the configuration was saved already, or an
        // index left over from an older model (see src/scripts/sync-seller-config-indexes.ts).
        if ((error as { code?: number })?.code === 11000) {
            const fields = Object.keys((error as { keyPattern?: Record<string, unknown> }).keyPattern ?? {});
            return {
                statusCode: 409,
                body: {
                    success: false,
                    error: {
                        code: "SELLER_CONFIG_ALREADY_EXISTS",
                        message: fields.includes("sellerVatTrn") && fields.includes("organizationId")
                            ? "Seller configuration already exists for sellerVatTrn"
                            : `A seller configuration with this ${fields.join(", ") || "value"} already exists.`,
                        fields,
                    },
                },
            };
        }

        return {
            statusCode: 500,
            body: {
                success: false,
                error: {
                    code: "SELLER_CONFIG_CREATE_FAILED",
                    message: error instanceof Error ? error.message : "Failed to create seller configuration",
                },
            },
        };
    }
};

export const getSellerConfig = async (
    sellerVatTrn: string,
    organizationId: string,
): Promise<SellerConfigServiceResponse> => {
    try {
        const parsedSellerVatTrn = sellerVatTrnParamSchema.parse(sellerVatTrn);
        const parsedOrganizationId = organizationIdSchema.parse(organizationId);
        const sellerConfig = await SellerConfigModel.findOne({
            organizationId: parsedOrganizationId,
            sellerVatTrn: parsedSellerVatTrn,
        }).select("+apiKey").lean();

        if (!sellerConfig) {
            return {
                statusCode: 404,
                body: {
                    success: false,
                    error: {
                        code: "SELLER_CONFIG_NOT_FOUND",
                        message: "Seller configuration was not found",
                    },
                },
            };
        }

        return {
            statusCode: 200,
            body: {
                success: true,
                data: toSellerConfigResponse(sellerConfig),
            },
        };
    } catch (error) {
        if (error instanceof ZodError) {
            return getValidationErrorResponse(error);
        }

        return {
            statusCode: 500,
            body: {
                success: false,
                error: {
                    code: "SELLER_CONFIG_FETCH_FAILED",
                    message: error instanceof Error ? error.message : "Failed to fetch seller configuration",
                },
            },
        };
    }
};

export const updateSellerConfig = async (
    sellerVatTrn: string,
    organizationId: string,
    payload: unknown,
): Promise<SellerConfigServiceResponse> => {
    try {
        const parsedSellerVatTrn = sellerVatTrnParamSchema.parse(sellerVatTrn);
        const parsedOrganizationId = organizationIdSchema.parse(organizationId);
        const parsedPayload = updateSellerConfigSchema.parse(payload);
        const sellerConfig = await SellerConfigModel.findOne({
            organizationId: parsedOrganizationId,
            sellerVatTrn: parsedSellerVatTrn,
        }).select("+apiKey");

        if (!sellerConfig) {
            return {
                statusCode: 404,
                body: {
                    success: false,
                    error: {
                        code: "SELLER_CONFIG_NOT_FOUND",
                        message: "Seller configuration was not found",
                    },
                },
            };
        }

        if (parsedPayload.apiKey !== undefined) {
            sellerConfig.apiKey = parsedPayload.apiKey;
        }

        if (parsedPayload.companyId !== undefined) {
            sellerConfig.companyId = parsedPayload.companyId;
        }

        if (parsedPayload.participantId !== undefined) {
            sellerConfig.participantId = parsedPayload.participantId;
        }

        if (parsedPayload.sellerLegalRegistrationId !== undefined) {
            sellerConfig.sellerLegalRegistrationId = parsedPayload.sellerLegalRegistrationId;
        }

        if (parsedPayload.sellerLegalRegistrationType !== undefined) {
            sellerConfig.sellerLegalRegistrationType = parsedPayload.sellerLegalRegistrationType;
        }

        if (parsedPayload.sellerLegalRegistrationAuthority !== undefined) {
            sellerConfig.sellerLegalRegistrationAuthority = parsedPayload.sellerLegalRegistrationAuthority;
        }

        if (parsedPayload.creditAccountScheme !== undefined) {
            sellerConfig.creditAccountScheme = parsedPayload.creditAccountScheme;
        }

        if (parsedPayload.creditAccountIban !== undefined) {
            sellerConfig.creditAccountIban = parsedPayload.creditAccountIban;
        }

        await sellerConfig.save();

        return {
            statusCode: 200,
            body: {
                success: true,
                message: "Seller configuration updated successfully",
                data: toSellerConfigResponse(sellerConfig),
            },
        };
    } catch (error) {
        if (error instanceof ZodError) {
            return getValidationErrorResponse(error);
        }

        return {
            statusCode: 500,
            body: {
                success: false,
                error: {
                    code: "SELLER_CONFIG_UPDATE_FAILED",
                    message: error instanceof Error ? error.message : "Failed to update seller configuration",
                },
            },
        };
    }
};
