/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./views/**/*.xian",
    "./modules/**/*.js",
    "./services/**/*.js",
    "./public/**/*.js"
  ],
  theme: {
    extend: {
      fontFamily: {
        sans: [
          "Inter",
          "ui-sans-serif",
          "system-ui",
          "-apple-system",
          "Segoe UI",
          "Roboto",
          "Helvetica Neue",
          "Arial",
          "sans-serif"
        ]
      }
    }
  },
  plugins: []
};
