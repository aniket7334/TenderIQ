// Appointments-app look (3 Dec 2026): bright sky blue (titles, links, buttons) with deep blue
// for the sidebar and hover fills. Kept under the name NAVY so every brand/blue/indigo class follows it.
const NAVY = {
  50: '#eef7fe',
  100: '#d8edfc',
  200: '#b3dcfa',
  300: '#80c4f5',
  400: '#43a6ee',
  500: '#168de4',
  600: '#0a74c9',
  700: '#0b5ea3',
  800: '#0b5a9a',
  900: '#0b4b82',
  950: '#08365f',
};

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
