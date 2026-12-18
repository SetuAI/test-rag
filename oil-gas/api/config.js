// Public client configuration. GOOGLE_CLIENT_ID is an OAuth "Web application" client ID (not a secret).
module.exports = (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json({ googleClientId: process.env.GOOGLE_CLIENT_ID || null });
};
