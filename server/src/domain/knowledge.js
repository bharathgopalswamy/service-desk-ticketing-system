/**
 * Knowledge base matching. Pure functions (no database), so the ranking
 * rules are easy to test and explain.
 *
 * An article is scored against a set of words (from a search box, or from a
 * ticket's title and description):
 *
 *   word in the article title       3 points
 *   word in the symptoms            2 points
 *   word in the resolution steps    1 point
 *   same category as the ticket   + 2 points (only if at least one word matched)
 *
 * A suggestion for a ticket needs at least 3 points from words alone (one
 * title word, or one word in both symptoms and steps); the category bonus
 * only changes the order, so an article isn't suggested just for sharing a
 * category and one passing word.
 *
 * Each word counts once per field, so repeating a word in an article can't
 * push it up the list. Ties go to the article linked to more tickets (it has
 * helped more often), then to the newer article.
 */

// Common words that would match almost every article.
const STOPWORDS = new Set(`
  a an and are as at be been but by can cannot could did do does doing for from had has have
  how i if in into is it its me my no not of on or our please since so some than that the their
  them then there these they this to too up us was we were what when where which while who why
  will with would you your yes also any all just get got getting still again new now today
  morning afternoon error issue problem help need needs working work works request requested every
  one two second team someone anyone`.split(/\s+/).filter(Boolean));

/** Words that differ only by these endings are treated as the same word ("printers" = "printer"). */
function stem(word) {
  if (word.length > 5 && word.endsWith("ing")) return word.slice(0, -3);
  if (word.length > 4 && word.endsWith("ies")) return `${word.slice(0, -3)}y`;
  if (word.length > 4 && word.endsWith("es") && /(ch|sh|x|ss)es$/.test(word)) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith("s") && !word.endsWith("ss")) return word.slice(0, -1);
  return word;
}

/**
 * Lower-case words of 2+ letters, without stopwords, stemmed, each once,
 * in the order they first appear. "Wi-Fi" and "wifi" both become "wifi".
 */
export function tokenize(text) {
  if (typeof text !== "string") return [];
  const words = text
    .toLowerCase()
    // Join hyphenated words ("wi-fi", "e-mail") so both spellings match.
    .replace(/(\p{L})-(\p{L})/gu, "$1$2")
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 2 && !STOPWORDS.has(w))
    .map(stem);
  return [...new Set(words)];
}

const FIELD_WEIGHTS = [["title", 3], ["symptoms", 2], ["resolution", 1]];
export const CATEGORY_BONUS = 2;

/**
 * How well one article matches the words. Returns { score, matched }, where
 * `matched` lists the words that were found (shown to the agent so they can
 * see why an article was suggested).
 */
export function scoreArticle(words, article, { category } = {}) {
  let score = 0;
  const matched = [];
  const fields = FIELD_WEIGHTS.map(([field, weight]) => [new Set(tokenize(article[field])), weight]);
  for (const word of words) {
    let hit = false;
    for (const [tokens, weight] of fields) {
      if (tokens.has(word)) {
        score += weight;
        hit = true;
      }
    }
    if (hit) matched.push(word);
  }
  const wordScore = score;
  if (matched.length && category && article.category === category) score += CATEGORY_BONUS;
  return { score, wordScore, matched };
}

function byRank(a, b) {
  return b.score - a.score || (b.article.linkCount ?? 0) - (a.article.linkCount ?? 0) || b.article.id - a.article.id;
}

const isArchived = (r) => (r.article.status === "archived" ? 1 : 0);

/**
 * Search box: articles matching any of the words, best first. An empty search
 * lists every article (most used first). `category` narrows the list.
 * Archived articles are left out unless includeArchived (staff browsing the
 * whole knowledge base), and then they come after all current articles.
 */
export function searchArticles(query, articles, { category, limit, includeArchived = false } = {}) {
  const words = tokenize(query);
  const results = articles
    .filter((a) => (includeArchived || a.status !== "archived") && (!category || a.category === category))
    .map((article) => ({ article, ...scoreArticle(words, article) }))
    .filter((r) => words.length === 0 || r.score > 0)
    .sort((a, b) => isArchived(a) - isArchived(b) || byRank(a, b));
  return limit ? results.slice(0, limit) : results;
}

/** Minimum word score for a suggestion (see the top of this file). */
export const SUGGESTION_MIN_SCORE = 3;

/**
 * Suggestions for a ticket: articles that match its title and description,
 * with the ticket's category as a tie-breaker bonus. Articles already linked
 * to the ticket and archived articles are left out.
 */
export function suggestArticles(ticket, articles, { exclude = [], limit = 3 } = {}) {
  const words = tokenize(`${ticket.title ?? ""} ${ticket.description ?? ""}`);
  if (!words.length) return [];
  const skip = new Set(exclude);
  return articles
    .filter((a) => a.status !== "archived" && !skip.has(a.id))
    .map((article) => ({ article, ...scoreArticle(words, article, { category: ticket.category }) }))
    .filter((r) => r.wordScore >= SUGGESTION_MIN_SCORE)
    .sort(byRank)
    .slice(0, limit);
}
