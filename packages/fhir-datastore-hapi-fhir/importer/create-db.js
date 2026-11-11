const { Pool } = require('pg');

const user = process.env.POSTGRES_USER || 'postgres'
const host = process.env.POSTGRES_SERVICE || 'localhost'
const database = process.env.POSTGRES_DATABASE || 'postgres'
const password = process.env.POSTGRES_PASSWORD || 'instant101'
const port = process.env.POSTGRES_PORT || 5432
const newDbs = process.env.NEW_DATABASE_NAME || 'hapi'
const newUser = process.env.NEW_DATABASE_USER || 'hapi'
const newUserPassword = process.env.NEW_DATABASE_PASSWORD || 'instant101'

const pool = new Pool({
  user,
  host,
  database,
  password,
  port
});

(async () => {
  let client
  try {
    client = await pool.connect()

    const createDb = async db => {
      //Check db exists before creating
      const result = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [db])

      if (!result.rows.length) {
        const existingUser = await client.query('SELECT 1 FROM pg_user WHERE usename = $1', [newUser])

        if (!existingUser.rows.length) {
          await client.query(`CREATE USER ${newUser} WITH ENCRYPTED PASSWORD '${newUserPassword}';`)
          console.log(`User ${newUser} created`)
        }

        await client.query(`CREATE DATABASE ${db};`)

        console.log(`Database '${db}' created successfully`)
      } else {
        console.log(`Database '${db}' already exists`)
      }
    }

    await Promise.all(newDbs.split(',').map(db => createDb(db)))
  } catch (error) {
    // Non-zero exit marks the importer task Failed so the deploy aborts.
    console.error('Error creating database:', error.message)
    process.exitCode = 1
  } finally {
    if (client) client.release()
    await pool.end()
  }
})();
