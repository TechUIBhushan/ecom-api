const { randomBytes } = require("crypto");
const random = () => randomBytes(32).toString("hex");
const db = "ecom_test_" + random().slice(0, 16);
Object.assign(process.env, {
  WEB_ORIGIN: "http://localhost:4200",
  MONGO_URI:
    "mongodb://127.0.0.1:27017/" +
    db +
    "?replicaSet=rs0&directConnection=true&serverSelectionTimeoutMS=3000",
  REDIS_URL: "redis://127.0.0.1:6379/14",
  SMTP_URL: "smtp://127.0.0.1:1025",
  MAIL_FROM: "accounts@example.test",
  JWT_SECRET: random(),
  DATA_KEY: random(),
  LOCAL_PROVIDER_KEY: random(),
});
module.exports = { db, random };
