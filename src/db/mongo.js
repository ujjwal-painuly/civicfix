const { MongoClient } = require('mongodb');
const { mongoUri, mongoDb } = require('../config');

const client = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 5000 });
let database;

async function connectMongo() {
  if (database) return database;
  await client.connect();
  database = client.db(mongoDb);
  await database.collection('reports').createIndex({ createdAt: -1, _id: -1 });
  await database.collection('reports').createIndex({ status: 1, createdAt: -1, _id: -1 });
  await database.collection('reports').createIndex({ severity: -1, createdAt: 1, _id: 1 });
  await database.collection('reports').createIndex({ nodeId: 1 });
  // A user's idempotency key is unique only when it is present. Seeded/demo
  // reports have no key and remain unaffected by this partial unique index.
  await database.collection('reports').createIndex(
    { createdBy: 1, idempotencyKey: 1 },
    {
      name: 'reports_createdBy_idempotencyKey_unique',
      unique: true,
      partialFilterExpression: { idempotencyKey: { $type: 'string' } }
    }
  );
  return database;
}

function getMongoDb() {
  if (!database) throw new Error('MongoDB is not connected. Start the database and restart the server.');
  return database;
}

async function closeMongo() {
  await client.close();
  database = undefined;
}

module.exports = { connectMongo, getMongoDb, closeMongo };
