import { Slate } from 'slates';
import { spec } from './spec';
import {
  downloadFile,
  exportUrl,
  generatePdf,
  getPageContent,
  manageCrawl,
  mapSite,
  runFunction,
  runPerformanceAudit,
  scrapePage,
  smartScrape,
  takeScreenshot,
  unblockPage,
  webSearch
} from './tools';
import { crawlFinished, crawlFinishes } from './triggers/crawl-finishes';

export let provider = Slate.create({
  spec,
  tools: [
    scrapePage,
    getPageContent,
    smartScrape,
    generatePdf,
    takeScreenshot,
    exportUrl,
    downloadFile,
    unblockPage,
    runPerformanceAudit,
    webSearch,
    runFunction,
    mapSite,
    manageCrawl
  ],
  triggerGroups: [crawlFinishes],
  triggers: [crawlFinished]
});
