import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import express from "express";
import session from "express-session";
import flash from "connect-flash";
import hbs from "hbs";
import { config } from "./config/env.js";
import { PUBLIC_DIR, VIEWS_DIR, PARTIALS_DIR } from "./config/paths.js";
import { actionAudit } from "./middleware/actionAudit.js";
import { csrfProtection } from "./middleware/csrf.js";
import { loadCurrentUser } from "./middleware/auth.js";
import { loadNavigation } from "./middleware/navigation.js";
import { errorHandler, notFound } from "./middleware/error.js";
import { securityHeaders } from "./middleware/securityHeaders.js";
import { MySQLSessionStore } from "./middleware/mysqlSessionStore.js";
import routes from "./routes/index.js";
import "./models/index.js";

const app = express();
app.locals.moduleLabel = "KitChain home";

if (config.isProduction) app.set("trust proxy", 1);

hbs.registerHelper("eq", (a, b) => a === b);
hbs.registerHelper("neq", (a, b) => a !== b);
hbs.registerHelper("currency", (value) => `₱${Number(value || 0).toFixed(2)}`);
hbs.registerHelper("includes", (list, value) => Array.isArray(list) && list.map(Number).includes(Number(value)));

for (const file of fs.readdirSync(PARTIALS_DIR).filter((name) => name.endsWith(".xian"))) {
  const name = path.basename(file, ".xian");
  hbs.registerPartial(name, fs.readFileSync(path.join(PARTIALS_DIR, file), "utf8"));
}

app.engine("xian", (filePath, options, callback) => hbs.__express(filePath, options, callback));
app.set("view engine", "xian");
app.set("views", VIEWS_DIR);

app.use(securityHeaders);
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static(PUBLIC_DIR));

app.use(
  session({
    name: "kitchain.sid",
    secret: config.sessionSecret,
    ...(config.nodeEnv === "test" ? {} : { store: new MySQLSessionStore() }),
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: "lax",
      secure: config.isProduction,
      maxAge: 24 * 60 * 60 * 1000
    }
  })
);

app.use(flash());
app.use(actionAudit);
app.use(csrfProtection);
app.use(loadCurrentUser);
app.use(loadNavigation);

app.use((req, res, next) => {
  res.locals.success_msg = req.flash("success_msg");
  res.locals.error_msg = req.flash("error_msg");
  next();
});

app.use(routes);
app.use(notFound);
app.use(errorHandler);

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  app.listen(config.port, () => {
    console.log(`KitChain listening on ${config.appUrl}`);
  });
}

export default app;
