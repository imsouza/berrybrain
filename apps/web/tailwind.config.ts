import type { Config } from "tailwindcss";

// Tailwind creates no class for ``bg-panel/60`` when a colour is a plain CSS
// variable: the element then keeps a default colour that ignores the theme.
const token = (variable: string) =>
  (({ opacityValue }: { opacityValue?: string }) =>
    opacityValue === undefined
      ? `var(${variable})`
      : `color-mix(in srgb, var(${variable}) calc(${opacityValue} * 100%), transparent)`) as unknown as string;

const config: Config = {
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        background: token("--color-background"),
        foreground: token("--color-foreground"),
        muted: token("--color-muted"),
        "muted-soft": token("--color-muted-soft"),
        "muted-faint": token("--color-muted-faint"),
        panel: token("--color-panel"),
        surface: token("--color-surface"),
        border: token("--color-border"),
        accent: token("--color-accent"),
        "accent-hover": token("--color-accent-hover"),
        "accent-soft": token("--color-accent-soft"),
        success: token("--color-success"),
        "success-hover": token("--color-success-hover"),
        "success-soft": token("--color-success-soft"),
        warning: token("--color-warning"),
        danger: token("--color-danger"),
      },
      // Nothing in the interface is smaller than 12 px.
      fontSize: {
        "2xs": ["0.75rem", { lineHeight: "1.125rem" }],
        xs: ["0.8125rem", { lineHeight: "1.25rem" }],
        sm: ["0.875rem", { lineHeight: "1.375rem" }],
        base: ["0.9375rem", { lineHeight: "1.5rem" }],
      },
      // A border without a colour class uses the theme, not Tailwind's light gray.
      borderColor: { DEFAULT: "var(--color-border)" },
    }
  },
  plugins: []
};

export default config;
