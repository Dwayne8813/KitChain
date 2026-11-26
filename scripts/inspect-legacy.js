import mysql from "mysql2/promise";

const connection = await mysql.createConnection({
  host: "127.0.0.1",
  port: 3306,
  user: "root",
  password: ""
});

const targets = process.argv.slice(2);
for (const database of targets) {
  console.log(`\n=== ${database} ===`);
  const [tables] = await connection.query(`SHOW TABLES FROM \`${database.replace(/`/g, "``")}\``);
  for (const row of tables) {
    const table = String(Object.values(row)[0]);
    const [columns] = await connection.query(
      `SHOW COLUMNS FROM \`${database.replace(/`/g, "``")}\`.\`${table.replace(/`/g, "``")}\``
    );
    console.log(`${table}: ${columns.map((col) => col.Field).join(", ")}`);
  }
}

await connection.end();
