import { Slate } from 'slates';
import { spec } from './spec';
import {
  addFriend,
  createComment,
  createExpense,
  createGroup,
  deleteComment,
  deleteExpense,
  deleteFriend,
  deleteGroup,
  getCategories,
  getCurrencies,
  getCurrentUser,
  getExpense,
  getFriend,
  getGroup,
  getUser,
  listComments,
  listExpenses,
  listFriends,
  listGroups,
  listNotifications,
  manageGroupMembers,
  updateExpense,
  updateUser
} from './tools';
import { expenseCreated, expenseEvents, expenseUpdated } from './triggers/expenses';
export let provider = Slate.create({
  spec,
  tools: [
    getCurrentUser,
    getUser,
    updateUser,
    listGroups,
    getGroup,
    createGroup,
    manageGroupMembers,
    deleteGroup,
    listExpenses,
    getExpense,
    createExpense,
    updateExpense,
    deleteExpense,
    listFriends,
    getFriend,
    addFriend,
    deleteFriend,
    listComments,
    createComment,
    deleteComment,
    listNotifications,
    getCurrencies,
    getCategories
  ],
  triggerGroups: [expenseEvents],
  triggers: [expenseCreated!, expenseUpdated!]
});
