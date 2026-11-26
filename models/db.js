import { Sequelize } from "sequelize";
import { config } from "../config/env.js";

export const sequelize = new Sequelize(config.db.name, config.db.user, config.db.password, {
  host: config.db.host,
  port: config.db.port,
  dialect: "mysql",
  logging: false,
  timezone: "+00:00",
  define: {
    underscored: true,
    charset: "utf8mb4",
    collate: "utf8mb4_unicode_ci"
  },
  pool: {
    max: 10,
    min: 0,
    acquire: 30000,
    idle: 10000
  }
});
