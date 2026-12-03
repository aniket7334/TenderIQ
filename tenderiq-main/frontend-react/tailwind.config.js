// Brand colour: CSS variables (globals.css) so the gradient theme can be switched; blue is the
// default. Kept under the name NAVY so every brand/blue/indigo class follows it.
const NAVY = Object.fromEntries(
  [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950].map((n) => [n, `rgb(var(--brand-${n}) / <alpha-value>)`]),
);

/** @type {import('tailwindcss').Config} */
export default {
  content: [
    './index.html',
    './src/**/*.{js,ts,jsx,tsx}',
  ],
  theme: {
    extend: {
      fontFamily: {
        sans: ['"Work Sans"', 'Inter', 'system-ui', 'sans-serif'],
        display: ['"Work Sans"', 'Inter', 'sans-serif'],
        serif: ['"Work Sans"', 'Inter', 'sans-serif'],
      },
      colors: {
        // One blue palette for brand/blue/indigo, plus cool greys
        brand: NAVY,
        blue: NAVY,
        indigo: NAVY,
        // cool greys (the design's light blue-grey background)
        gray: {
          50: '#f5f8fb',
          100: '#edf1f6',
          200: '#e1e7ee',
          300: '#cdd5df',
          400: '#98a3b3',
          500: '#6b7686',
          600: '#515b69',
          700: '#3b4451',
          800: '#252c36',
          900: '#161b23',
          950: '#0c1016',
        },
      },
      width: {
        sidebar: '280px',
        'sidebar-collapsed': '80px',
      },
      minWidth: {
        sidebar: '280px',
      },
      keyframes: {
        fadeIn: {
          '0%': { opacity: '0' },
          '100%': { opacity: '1' },
        },
        slideUp: {
          '0%': { transform: 'translateY(10px)' },
          '100%': { transform: 'translateY(0)' },
        },
        float: {
          '0%, 100%': { transform: 'translateY(0)' },
          '50%': { transform: 'translateY(-8px)' },
        },
      },
      animation: {
        fadeIn: 'fadeIn 0.3s ease-in-out',
        slideUp: 'slideUp 0.3s ease-out',
        float: 'float 6s ease-in-out infinite',
      },
    },
  },
  plugins: [require('@tailwindcss/forms')],
}
