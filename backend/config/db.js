
const mysql = require('mysql2/promise');
require('dotenv').config();

// No TLS options here: the App Engine socket and the Cloud SQL Auth Proxy both
// encrypt the connection to Cloud SQL themselves.

const pool = mysql.createPool({
    // On App Engine, Cloud SQL is reached through a Unix socket that App Engine
    // provides at /cloudsql/<connection name>; host and port are ignored then.
    socketPath: process.env.DB_SOCKET_PATH || undefined,
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,

    waitForConnections: true,
    connectionLimit: 5,
    queueLimit: 0
});

module.exports = pool;
