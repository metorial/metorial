import { Slate } from 'slates';
import { spec } from './spec';
import {
  addBookmark,
  checkForUpdates,
  deleteBookmark,
  getBookmarkDates,
  getBookmarkHashes,
  getBookmarks,
  getTagSuggestions,
  listAllBookmarks,
  listRecentBookmarks,
  listTags,
  manageTag
} from './tools';
import { bookmarkAdded, bookmarkEvents } from './triggers/bookmarks';
export let provider = Slate.create({
  spec,
  tools: [
    addBookmark,
    deleteBookmark,
    getBookmarks,
    listRecentBookmarks,
    listAllBookmarks,
    getTagSuggestions,
    listTags,
    manageTag,
    checkForUpdates,
    getBookmarkDates,
    getBookmarkHashes
  ],
  triggerGroups: [bookmarkEvents],
  triggers: [bookmarkAdded]
});
