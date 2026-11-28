export function detectProductStore(url) {
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
  if (['amazon.com.br', 'www.amazon.com.br'].includes(url.hostname)) return 'amazon';
  if (['mercadolivre.com.br', 'www.mercadolivre.com.br', 'produto.mercadolivre.com.br'].includes(url.hostname)) return 'ml';
  return null;
}
