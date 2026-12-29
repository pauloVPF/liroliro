// Apenas a URL pública e a chave PUBLICÁVEL do projeto. Nunca use service_role ou secret.
const CLOUD_CONFIG = Object.freeze({
  url: 'https://qdmwgccjtfwnmlqstoon.supabase.co',
  publishableKey: 'sb_publishable_h-S2nfRoTV3UtaNZQpEobQ_j1hD5UqF',
  // Chave PÚBLICA (site key) do Cloudflare Turnstile. Vazia = sem CAPTCHA.
  // Preencha e publique ANTES de ligar o CAPTCHA no Supabase.
  turnstileSiteKey: '0x4AAAAAAGxZqeVHoMJCPLbr'
});
