export function promptSecret(label) {
  if (!process.stdin.isTTY || typeof process.stdin.setRawMode !== "function") {
    return Promise.reject(new Error("Run this command in an interactive terminal to enter the password."));
  }

  return new Promise((resolve, reject) => {
    let value = "";
    const previousRawMode = process.stdin.isRaw;
    process.stdout.write(label);
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.setEncoding("utf8");

    const finish = (error) => {
      process.stdin.removeListener("data", onData);
      process.stdin.setRawMode(previousRawMode);
      process.stdin.pause();
      process.stdout.write("\n");
      if (error) reject(error);
      else resolve(value);
    };

    const onData = (chunk) => {
      for (const character of chunk) {
        if (character === "\u0003") return finish(new Error("Password entry cancelled."));
        if (character === "\r" || character === "\n") return finish();
        if (character === "\u007f" || character === "\b") {
          if (value.length) {
            value = Array.from(value).slice(0, -1).join("");
            process.stdout.write("\b \b");
          }
          continue;
        }
        if (character >= " ") {
          value += character;
          process.stdout.write("*");
        }
      }
    };

    process.stdin.on("data", onData);
  });
}

export async function promptNewPassword() {
  const password = await promptSecret("Admin password (minimum 12 characters): ");
  if (password.length < 12) throw new Error("Admin password must be at least 12 characters.");
  const confirmation = await promptSecret("Confirm admin password: ");
  if (password !== confirmation) throw new Error("Passwords do not match.");
  return password;
}