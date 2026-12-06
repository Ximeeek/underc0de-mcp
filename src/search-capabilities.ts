import { load } from 'cheerio';
import { ForumError } from './errors.js';

/** Inspect the native form only; never inspect or answer quoted verification text. */
export function requireNativeSearchAccess(html: string, sourceUrl: string): void {
  const $ = load(html);
  const forms = $('form[action]').filter((_, element) => {
    if ($(element).parents('#forumposts,.post,.inner,blockquote,.quote,pre,code').length) return false;
    try {
      const url = new URL($(element).attr('action')!, sourceUrl);
      return url.origin === 'https://underc0de.org' && url.pathname === '/foro/index.php' && new URLSearchParams(url.search.slice(1).replace(/;/g, '&')).get('action') === 'search2';
    } catch { return false; }
  });
  const form = forms.filter((_, element) => $(element).find('input[name="search"],textarea[name="search"]').length > 0);
  if (!form.length) throw new ForumError('SEARCH_UNAVAILABLE', 'The native search form is not available in this session. Browse boards or use search_board_titles; no empty native search is inferred.');
  const verification = form.find('input[name]').filter((_, element) => /^search_vv\[(?:q|code)\](?:\[[^\]]+\])?$/.test($(element).attr('name') ?? '') && $(element).attr('type')?.toLowerCase() !== 'hidden').length > 0 || form.find('[data-sitekey],iframe[src*="recaptcha"],iframe[src*="hcaptcha"]').length > 0;
  if (verification) throw new ForumError('SEARCH_VERIFICATION_REQUIRED', 'This native search form requires normal human verification. The MCP does not answer verification questions. Use search_board_titles for a bounded title scan, or perform search normally and supply its topic/message URLs.', { nativeSearchExecuted: false, suggestedTool: 'search_board_titles' });
}
