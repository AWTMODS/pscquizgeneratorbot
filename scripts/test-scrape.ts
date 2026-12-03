import { DEFAULT_SCRAPE_FEED_URL, scrapeKeralaPscFeedPage } from "../src/scraper";

async function main(): Promise<void> {
  const startIndex = Number.parseInt(process.argv[2] ?? "1", 10) || 1;
  const maxPapers = Number.parseInt(process.argv[3] ?? "3", 10) || 3;

  console.log(
    `Scraping Kerala PSC Mock Tests (startIndex=${startIndex}, maxPapers=${maxPapers})...`
  );

  const result = await scrapeKeralaPscFeedPage(
    DEFAULT_SCRAPE_FEED_URL,
    startIndex,
    maxPapers
  );

  console.log(
    `Done! Papers processed: ${result.papersProcessed}/${result.totalResults}, Valid Telegram quizzes extracted: ${result.questions.length}`
  );

  for (const q of result.questions.slice(0, 3)) {
    console.log("\n----------------------------------------");
    console.log("Source:", q.sourceTitle);
    console.log("Question:", q.question);
    q.options.forEach((opt, idx) => {
      const marker = idx === q.correctOptionId ? " [CORRECT]" : "";
      console.log(`  ${idx + 1}. ${opt}${marker}`);
    });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
