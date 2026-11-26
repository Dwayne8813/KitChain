import mysql from "mysql2/promise";
import { config } from "../config/env.js";
import { sequelize } from "../models/db.js";

const ROLE_MAP = {
  admin: "admin",
  manager: "manager",
  cashier: "cashier",
  staff: "staff",
  client: "customer",
  visitor: "customer",
  visitors: "customer",
  customer: "customer"
};

async function sourceConnection(database) {
  return mysql.createConnection({
    host: config.db.host,
    port: config.db.port,
    user: config.db.user,
    password: config.db.password,
    database
  });
}

async function insertUser({ full_name, email, password_hash, role, phone = null }) {
  if (!email || !password_hash) return;
  await sequelize.query(
    `INSERT IGNORE INTO users
      (full_name, email, phone, password_hash, role, status, email_verified_at, created_at, updated_at)
     VALUES (:full_name, :email, :phone, :password_hash, :role, 'active', NOW(), NOW(), NOW())`,
    {
      replacements: {
        full_name: full_name || "Imported user",
        email: String(email).toLowerCase(),
        phone,
        password_hash,
        role: ROLE_MAP[String(role).toLowerCase()] || "customer"
      }
    }
  );
}

async function importUsers(database, rowMap) {
  let connection;
  try {
    connection = await sourceConnection(database);
    const [rows] = await connection.query("SELECT * FROM Users");
    for (const row of rows) {
      await insertUser(rowMap(row));
    }
    console.log(`${database}: imported/checked ${rows.length} users`);
  } catch (error) {
    console.log(`${database}: skipped users (${error.code || error.message})`);
  } finally {
    if (connection) await connection.end();
  }
}

async function importPos() {
  let connection;
  try {
    connection = await sourceConnection("RestoPOS");
    const [categories] = await connection.query("SELECT * FROM Categories");
    for (const row of categories) {
      await sequelize.query(
        `INSERT IGNORE INTO categories (name, description, status, created_at, updated_at)
         VALUES (:name, :description, 'active', NOW(), NOW())`,
        { replacements: { name: row.name, description: row.description || null } }
      );
    }
    const [products] = await connection.query("SELECT * FROM Products");
    for (const row of products) {
      const [category] = await sequelize.query("SELECT id FROM categories WHERE name = :name LIMIT 1", {
        replacements: { name: row.categoryName || null }
      });
      await sequelize.query(
        `INSERT IGNORE INTO products
          (sku, category_id, name, description, price, cost, stock, reorder_level, image_url, status, created_at, updated_at)
         VALUES (:sku, :category_id, :name, :description, :price, :cost, :stock, :reorder_level, :image_url, :status, NOW(), NOW())`,
        {
          replacements: {
            sku: row.sku,
            category_id: category[0]?.id || null,
            name: row.name,
            description: row.description || null,
            price: row.price || 0,
            cost: row.cost || 0,
            stock: row.stock || 0,
            reorder_level: row.reorderLevel || 5,
            image_url: row.imageUrl || null,
            status: row.isArchived ? "archived" : "active"
          }
        }
      );
    }
    console.log(`RestoPOS: imported/checked ${categories.length} categories, ${products.length} products`);
  } catch (error) {
    console.log(`RestoPOS: skipped catalog (${error.code || error.message})`);
  } finally {
    if (connection) await connection.end();
  }
}

async function importServeSyncCatalog() {
  let connection;
  try {
    connection = await sourceConnection("ServeSync_E-Commerce_Atienza");
    const [categories] = await connection.query("SELECT * FROM Categories");
    for (const row of categories) {
      await sequelize.query(
        `INSERT IGNORE INTO categories (name, description, status, created_at, updated_at)
         VALUES (:name, :description, 'active', NOW(), NOW())`,
        { replacements: { name: row.category_name, description: row.description || null } }
      );
    }
    const [products] = await connection.query("SELECT * FROM Products");
    for (const row of products) {
      const [category] = await sequelize.query("SELECT id FROM categories WHERE name = :name LIMIT 1", {
        replacements: { name: row.category_name || null }
      });
      await sequelize.query(
        `INSERT IGNORE INTO products
          (sku, category_id, name, description, price, image_url, availability, status, archived_at, created_at, updated_at)
         VALUES (:sku, :category_id, :name, :description, :price, :image_url, :availability, :status, :archived_at, NOW(), NOW())`,
        {
          replacements: {
            sku: `SS-${row.id}`,
            category_id: category[0]?.id || null,
            name: row.product_name,
            description: row.description || null,
            price: row.price || 0,
            image_url: row.image ? `/uploads/${row.image}` : null,
            availability: row.availability ? 1 : 0,
            status: row.status === "archived" ? "archived" : "active",
            archived_at: row.archived_at || null
          }
        }
      );
    }
    console.log(`ServeSync: imported/checked ${categories.length} categories, ${products.length} products`);
  } catch (error) {
    console.log(`ServeSync: skipped catalog (${error.code || error.message})`);
  } finally {
    if (connection) await connection.end();
  }
}

async function importTables() {
  let connection;
  try {
    connection = await sourceConnection("restoflowreservation");
    const [rows] = await connection.query("SELECT * FROM tables");
    for (const row of rows) {
      const status = ["available", "occupied", "out_of_service"].includes(row.status) ? row.status : "available";
      await sequelize.query(
        `INSERT IGNORE INTO dining_tables (table_number, capacity, status, created_at, updated_at)
         VALUES (:table_number, :capacity, :status, NOW(), NOW())`,
        { replacements: { table_number: row.tableNumber, capacity: row.capacity || 4, status } }
      );
    }
    console.log(`reservation: imported/checked ${rows.length} tables`);
  } catch (error) {
    console.log(`reservation: skipped tables (${error.code || error.message})`);
  } finally {
    if (connection) await connection.end();
  }
}

async function importEmployees() {
  let connection;
  try {
    connection = await sourceConnection("RestoFlowPayroll");
    const [rows] = await connection.query("SELECT * FROM employees");
    for (const row of rows) {
      await sequelize.query(
        `INSERT IGNORE INTO employees
          (employee_code, first_name, last_name, position, contact_number, daily_rate, employment_status, created_at, updated_at)
         VALUES (:code, :first, :last, :position, :contact, :rate, :status, NOW(), NOW())`,
        {
          replacements: {
            code: row.employee_code,
            first: row.first_name,
            last: row.last_name,
            position: row.position,
            contact: row.contact_number,
            rate: row.daily_rate || 0,
            status: row.employment_status === "inactive" ? "inactive" : "active"
          }
        }
      );
    }
    console.log(`StaffPay: imported/checked ${rows.length} employees`);
  } catch (error) {
    console.log(`StaffPay: skipped employees (${error.code || error.message})`);
  } finally {
    if (connection) await connection.end();
  }
}

async function run() {
  console.log("Importing master data into KitChain (transactional history is intentionally skipped).");

  await importUsers("RestoPOS", (row) => ({ full_name: row.name, email: row.email, password_hash: row.password, role: row.role }));
  await importUsers("restoflowreservation", (row) => ({ full_name: row.name, email: row.email, password_hash: row.password, role: row.role }));
  await importUsers("ServeSync_E-Commerce_Atienza", (row) => ({
    full_name: row.full_name,
    email: row.email,
    password_hash: row.password,
    role: row.role,
    phone: row.phone
  }));
  await importUsers("RestoFlowPayroll", (row) => ({ full_name: row.name, email: row.email, password_hash: row.password, role: row.role }));

  await importPos();
  await importServeSyncCatalog();
  await importTables();
  await importEmployees();

  console.log("Master-data import complete.");
}

try {
  await run();
} catch (error) {
  console.error("Import failed:", error);
  process.exitCode = 1;
} finally {
  await sequelize.close();
}
