import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        background: "var(--color-background)",
        foreground: "var(--color-foreground)",
        muted: "var(--color-muted)",
        "muted-soft": "var(--color-muted-soft)",
        "muted-faint": "var(--color-muted-faint)",
        panel: "var(--color-panel)",
        surface: "var(--color-surface)",
        border: "var(--color-border)",
        accent: "var(--color-accent)",
        "accent-hover": "var(--color-accent-hover)",
        "accent-soft": "var(--color-accent-soft)",
        success: "var(--color-success)",
        "success-hover": "var(--color-success-hover)",
        "success-soft": "var(--color-success-soft)",
        warning: "var(--color-warning)",
        danger: "var(--color-danger)"
      }
    }
  },
  plugins: []
};

export default config;
