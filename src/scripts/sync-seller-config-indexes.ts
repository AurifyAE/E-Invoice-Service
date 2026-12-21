/**
 * Brings the sellerconfigs indexes in line with seller-config.model.ts.
 *
 * companyId, participantId and sellerVatTrn were each `unique: true` until
 * early September 2026 (add4144). The model dropped that (beae599, 6472283) in
 * favour of one unique { organizationId, sellerVatTrn }, but Mongoose never
 * drops an index, so a database built before then still refuses a second
 * configuration with the same Company ID ("E11000 ... index: companyId_1").
 *
 * Dry run by default: prints the index changes and the configurations that
 * share a companyId, participantId or sellerVatTrn (API keys never printed).
 *
 *   MONGODB_URI=<uri> npx tsx src/scripts/sync-seller-config-indexes.ts --expect-db=ERP-E-Invoice
 *   MONGODB_URI=<uri> npx tsx src/scripts/sync-seller-config-indexes.ts --expect-db=ERP-E-Invoice --execute
 *
 * --execute drops only the indexes the model no longer declares and creates
 * the ones it is missing (Model.syncIndexes). It changes no documents.
 */
import dotenv from "dotenv";
import mongoose from "mongoose";
import { SellerConfigModel } from "../models/seller-config.model.js";

dotenv.config();

const argv = process.argv.slice(2);
const EXECUTE = argv.includes("--execute");
const EXPECT_DB = argv.find((arg) => arg.startsWith("--expect-db="))?.slice("--expect-db=".length);

const describeSharedValues = async (field: "companyId" | "participantId" | "sellerVatTrn") => {
    const groups = await SellerConfigModel.aggregate<{ _id: unknown; rows: Record<string, unknown>[] }>([
        { $group: {
            _id: `$${field}`,
            count: { $sum: 1 },
            rows: { $push: {
                _id: "$_id",
                organizationId: "$organizationId",
                sellerVatTrn: "$sellerVatTrn",
                companyId: "$companyId",
                participantId: "$participantId",
                createdAt: "$createdAt",
            } },
        } },
        { $match: { count: { $gt: 1 } } },
    ]);
    if (groups.length === 0) return;
    console.log(`\nConfigurations sharing a ${field}:`);
    groups.forEach((group) => {
        console.log(`  ${field} ${String(group._id)}`);
        group.rows.forEach((row) => console.log(`    ${JSON.stringify(row)}`));
    });
};

const main = async () => {
    const uri = process.env.MONGODB_URI;
    if (!uri) throw new Error("MONGODB_URI is not set.");

    await mongoose.connect(uri);
    const dbName = mongoose.connection.db?.databaseName;
    console.log(`Database: ${dbName}${EXECUTE ? "" : " (dry run)"}`);
    if (EXPECT_DB && dbName !== EXPECT_DB) {
        throw new Error(`Connected to "${dbName}", expected "${EXPECT_DB}". Nothing was changed.`);
    }

    const existing = await SellerConfigModel.collection.indexes();
    console.log("\nIndexes now:");
    existing.forEach((index) => {
        console.log(`  ${index.name} ${JSON.stringify(index.key)}${index.unique ? " unique" : ""}`);
    });

    const diff = await SellerConfigModel.diffIndexes();
    console.log(`\nTo drop:   ${diff.toDrop.length ? diff.toDrop.join(", ") : "none"}`);
    console.log(`To create: ${diff.toCreate.length ? diff.toCreate.map((index) => JSON.stringify(index)).join(", ") : "none"}`);

    if (EXECUTE) {
        // A unique { organizationId, sellerVatTrn } cannot be built over existing duplicates; that throws here.
        const dropped = await SellerConfigModel.syncIndexes();
        console.log(`\nDone. Dropped: ${dropped.length ? dropped.join(", ") : "none"}`);
    } else {
        console.log("\nDry run - nothing was changed. Re-run with --execute to apply.");
    }

    await describeSharedValues("companyId");
    await describeSharedValues("participantId");
    await describeSharedValues("sellerVatTrn");
};

main()
    .catch((error) => {
        console.error(error instanceof Error ? error.message : error);
        process.exitCode = 1;
    })
    .finally(() => mongoose.disconnect());
