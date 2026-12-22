/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        steel: { DEFAULT: '#3A4048', deep: '#2C3138' },
        electric: { DEFAULT: '#1F6FFF', tint: '#E9F1FE', bright: '#82ADFF' },
        hazard: '#FFC400',
        'light-steel': '#F3F4F6',
        ink: '#1B1F24',
        'steel-text': { DEFAULT: '#566069', dark: '#A6AFB8' },
        hairline: '#DFE3E8',
      },
      fontFamily: {
        display: ['Archivo', 'ui-sans-serif', 'system-ui', '-apple-system', 'Segoe UI', 'sans-serif'],
        sans: ['Archivo', 'ui-sans-serif', 'system-ui', '-apple-system', 'Segoe UI', 'sans-serif'],
        mono: ['"IBM Plex Mono"', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'Consolas', 'monospace'],
      },
      borderRadius: {
        machined: '2px',
        photo: '4px',
      },
    },
  },
  plugins: [],
};
