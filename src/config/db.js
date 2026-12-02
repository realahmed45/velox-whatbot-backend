const mongoose = require("mongoose");
const logger = require("../utils/logger");

const connectDB = async () => {
  try {
    const conn = await mongoose.connect(process.env.MONGODB_URI, {
      maxPoolSize: 10,
      serverSelectionTimeoutMS: 5000,
      socketTimeoutMS: 45000,
    });
    logger.info(`MongoDB connected: ${conn.connection.host}`);
    // One-off, idempotent: agents who joined before review-first approval
    // (Dec 2026) never accepted terms; they stay approved. New agents always
    // carry termsAcceptedAt, so they are never touched.
    try {
      const Consultant = require("../models/Consultant");
      const r = await Consultant.updateMany(
        { termsAcceptedAt: { $exists: false }, status: { $nin: ["approved", "suspended"] } },
        { $set: { status: "approved", approvedAt: new Date(), approvedBy: "migration:review-first" } },
      );
      if (r.modifiedCount) logger.info(`[migration] ${r.modifiedCount} existing agent(s) kept approved`);
    } catch (e) {
      logger.warn("[migration] agent status migration failed", { err: e.message });
    }
  } catch (err) {
    logger.error(`MongoDB connection error: ${err.message}`);
    process.exit(1);
  }
};

mongoose.connection.on("disconnected", () => {
  logger.warn("MongoDB disconnected — retrying...");
});

module.exports = connectDB;
