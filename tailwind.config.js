/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        // Company colour: src/lib/theme.ts sets these variables (defaults in index.css).
        brand: {
          ...Object.fromEntries(
            [50, 100, 200, 300, 400, 500, 600, 700, 800, 900].map((n) => [n, `rgb(var(--brand-${n}) / <alpha-value>)`]),
          ),
          // Dark menu: deep shades of the company colour.
          sidebar: 'rgb(var(--brand-sidebar) / <alpha-value>)',
          'sidebar-end': 'rgb(var(--brand-sidebar-end) / <alpha-value>)',
          'sidebar-muted': 'rgb(var(--brand-sidebar-muted) / <alpha-value>)',
        },
        ink: {
          DEFAULT: '#0f2a2a',
          soft: '#334848',
          muted: '#5f7473',
        },
        /** Page background and hairlines of cards. */
        canvas: '#f6f9f9',
        line: '#e5ecec',
        mint: {
          50: '#f1faf8',
          100: '#e8f6f3',
          200: '#cdeee9',
        },
      },
      fontFamily: {
        sans: ['Inter', 'ui-sans-serif', 'system-ui', 'Segoe UI', 'Roboto', 'sans-serif'],
      },
      boxShadow: {
        card: '0 1px 2px 0 rgb(15 42 42 / 0.04), 0 2px 6px -1px rgb(15 42 42 / 0.05)',
      },
    },
  },
  plugins: [],
};
