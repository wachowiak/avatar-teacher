// Imported first by every test that touches the server, before the database
// module loads. Tests must never read or write the family's real data.
if (process.env.DB_FILE !== ":memory:") {
  throw new Error('Run the tests with "npm test": they need DB_FILE=":memory:" so the real database is never touched.');
}
