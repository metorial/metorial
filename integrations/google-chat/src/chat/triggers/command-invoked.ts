import { commandInvoked as contract } from '@slates/adapter-chat';
import { spec } from '../../spec';
import {
  type GoogleChatInteractionEvent,
  googleChatInteractionEvents,
  isGoogleChatMessageActionEvent
} from '../../triggers/interactionEvents';
import {
  isGoogleChatCommandEvent,
  mapGoogleChatEventAuthor,
  mapGoogleChatEventChannel,
  mapGoogleChatEventMessage
} from '../lib/event-mappers';
import { getGoogleChatAppIdentity } from '../lib/identity';
import { type GoogleChatMessageResource, mapGoogleChatAuthor } from '../lib/mappers';
import { googleChatAppAuthMethods, googleChatAppScopes } from '../lib/scopes';

// Slash commands arrive as MESSAGE, quick commands as APP_COMMAND: https://developers.google.com/workspace/chat/commands
export let chatCommandInvoked = contract
  .implement(spec, googleChatInteractionEvents)
  .scopes(googleChatAppScopes)
  .authMethods(googleChatAppAuthMethods)
  .matches(payload => isGoogleChatCommandEvent(payload))
  .map(async ctx => {
    let event = ctx.input as GoogleChatInteractionEvent;
    let identity = getGoogleChatAppIdentity(ctx.auth, contract.key);
    let rawMessage = event.message as GoogleChatMessageResource | undefined;
    // A message action targets someone else's message: its command, text and sender are not
    // the invocation's. https://developers.google.com/workspace/chat/commands
    let isMessageAction = isGoogleChatMessageActionEvent(event);
    let commandMessage = isMessageAction ? undefined : rawMessage;
    let annotation = commandMessage?.annotations?.find(
      entry => entry.type === 'SLASH_COMMAND'
    )?.slashCommand;
    let metadata = event.appCommandMetadata;

    let commandIdValue =
      commandMessage?.slashCommand?.commandId ??
      annotation?.commandId ??
      metadata?.appCommandId;
    let commandId = commandIdValue === undefined ? undefined : String(commandIdValue);
    let name =
      annotation?.commandName?.replace(/^\//, '').trim() ||
      (commandId ? `command-${commandId}` : 'command');
    let text = commandMessage?.argumentText?.trim() || undefined;

    let mapped = rawMessage?.name ? mapGoogleChatEventMessage(event, identity) : undefined;
    let channel = mapped?.channel ?? mapGoogleChatEventChannel(event, identity);
    let threadId =
      mapped?.message.threadId ?? (event.thread as { name?: string } | undefined)?.name;

    let id = commandMessage?.name
      ? `${commandMessage.name}:command`
      : `${event.space.name}:command:${commandId ?? 'unknown'}:${event.user?.name ?? 'unknown'}:${event.eventTime ?? ''}`;

    return {
      type: 'chat.command.invoked',
      id,
      output: {
        type: 'chat.command.invoked' as const,
        id,
        name,
        commandId,
        text,
        // Event.user is the person who interacted with the app.
        author: isMessageAction
          ? mapGoogleChatAuthor(event.user, { isMe: false })
          : mapGoogleChatEventAuthor(event),
        channelId: event.space.name,
        threadId,
        message: mapped?.message,
        channel,
        thread: mapped?.thread,
        raw: event
      }
    };
  })
  .build();
