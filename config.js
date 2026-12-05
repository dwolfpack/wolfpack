// Fill these in once, before loading the extension and deploying the web app.
// Supabase dashboard > Project Settings > API.
// The anon key is safe to ship in client code: Row Level Security keeps each
// user's list private (see supabase/schema.sql).
window.STOCKWATCH_CONFIG = {
  supabaseUrl: "",      // e.g. "https://abcdxyz.supabase.co"
  supabaseAnonKey: "",  // starts with "eyJ..."
  refreshSeconds: 60,
  // Where the latest version is published (GitHub Pages). Used for the "new version" banner.
  updateUrl: "https://dwolfpack.github.io/wolfpack/version.json",
};
