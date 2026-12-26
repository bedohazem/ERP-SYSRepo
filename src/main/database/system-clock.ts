import Database from 'better-sqlite3';

let reader: Database.Statement | null = null;

/**
 * وقت ساعة الجهاز الفعلي بالمللي ثانية.
 *
 * Date.now() على Windows بيحسب من آخر قراءة للساعة ومش بيراجعها
 * إلا كل دقيقة، فتقديم الساعة ما بيظهرش فيه على طول. SQLite بيسأل
 * النظام كل مرة، وهو نفسه مصدر أوقات الفواتير المسجلة.
 *
 * اتصال مستقل في الذاكرة، عشان القراءة ما تفتحش قاعدة المحل
 * وقت ما تكون مقفولة للاسترجاع.
 */
export function readSystemClockMs(): number {
  reader ??= new Database(':memory:')
    .prepare("SELECT CAST(unixepoch('subsec') * 1000 AS INTEGER)")
    .pluck();

  return Number(reader.get());
}
