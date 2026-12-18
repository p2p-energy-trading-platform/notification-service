export const theme = {
  page: '#f6f8fb',
  surface: '#ffffff',
  well: '#eef2f8',
  border: '#e3e8f0',
  textPrimary: '#0d1b36',
  textSecondary: '#3d4f6e',
  textTertiary: '#6b7a99',
  logo: '#0d1b36',
  accent: '#0ea592',
  accentText: '#ffffff',
  font: "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif",
} as const;

// Used only by mail apps that support <style>. The inline styles work everywhere.
export const enhancements = `
  :root { color-scheme: light dark; supported-color-schemes: light dark; }
  @media (prefers-color-scheme: dark) {
    .gx-page { background-color: #0c1424 !important; }
    .gx-card { background-color: #152035 !important; border-color: #22324d !important; border-top-color: #0ea592 !important; }
    .gx-well { background-color: #1c2e48 !important; border-color: #22324d !important; }
    .gx-logo { background-color: #0ea592 !important; }
    .gx-text-primary { color: #e2eaf4 !important; }
    .gx-text-secondary { color: #a8bdd4 !important; }
    .gx-text-tertiary { color: #7a90a8 !important; }
  }
  @media only screen and (max-width: 600px) {
    .gx-card-body { padding: 28px 20px !important; }
  }
`;
