// Load the MongoDB driver in Node's own realm for its BSON and Promise checks.
const { TestEnvironment } = require("jest-environment-node");
class DatabaseEnvironment extends TestEnvironment {
  async setup() {
    await super.setup();
    this.global.nativeMongoose = require("mongoose");
    this.global.nativeMongoose.deleteModel(/.*/);
  }
}
module.exports = DatabaseEnvironment;
