import { InvoiceSubmissionModel } from "../models/invoice-submission.model.js";

/**
 * Companies of one organization share its Aigentrix API key but number their own
 * documents, so a submission is unique per organization, company and documentId.
 * Mongoose never drops an index by itself: the earlier unique index on organization
 * and documentId would keep letting one company's document number shadow another's.
 */
const LEGACY_SUBMISSION_INDEX = "organizationId_1_documentId_1";
const NAMESPACE_NOT_FOUND = 26;

const isNamespaceNotFound = (error: unknown): boolean =>
    typeof error === "object" && error !== null && (error as { code?: unknown }).code === NAMESPACE_NOT_FOUND;

export const migrateIndexes = async (): Promise<void> => {
    const collection = InvoiceSubmissionModel.collection;
    try {
        const indexes = await collection.indexes();
        if (indexes.some((index) => index.name === LEGACY_SUBMISSION_INDEX && index.unique)) {
            await collection.dropIndex(LEGACY_SUBMISSION_INDEX);
            console.log(`Dropped legacy unique index ${collection.collectionName}.${LEGACY_SUBMISSION_INDEX}`);
        }
    } catch (error) {
        if (!isNamespaceNotFound(error)) throw error;
    }

    // Build the current indexes now, so a conflict with existing data is reported at startup.
    try {
        await InvoiceSubmissionModel.createIndexes();
    } catch (error) {
        console.error(`Index build failed for ${collection.collectionName}:`, error instanceof Error ? error.message : error);
    }
};
