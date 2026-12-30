# Honest undo and safe discard

## Changes to files

- Discarding is asked about one conversation. Pressing it in the next one asks again instead of deleting that one's copy.
- A copy whose files were not counted, because the app closed during a reply, no longer claims to hold none. The files are counted at the next start.
- Undo works for replies that wrote many files, also right after a restart, and never reports a file as undone that is not. Opening such a conversation no longer keeps the app busy without end.
- The card of a reply says when its files were undone or discarded, or stay in another conversation. The model is told which of its changes are not in the folder.
- Trying a failed or stopped reply again keeps what it had done as an earlier version, with its undo.
- After another folder is chosen, a CLI starts there and does not go on in the earlier one.

## Conversations

- A request can be stopped while it is still being prepared. Its text goes back to the composer.
- CLI work may take longer than 30 minutes, and waiting for an approval no longer ends it. A program that stays silent for five minutes is still stopped.

## Speed

- Long replies with many steps take much less work while they are written.
- A large conversation is saved every ten seconds instead of every three while it is being answered.

## Screens and texts

- A phone that runs alone offers to try a stopped or failed reply again, change the request or the model. A paired phone can continue a stopped reply. Both say once that it did not finish.
- On the phone, the permission is picked from a list instead of changing with one press. The three permissions have the same names everywhere.
- A pairing link that is not valid stays in its field with the reason below it. Half written answers to a question stay when another conversation is opened.
- Errors about a program that is not signed in or not installed offer its command to copy at the computer.
- Texts say what really happens: without web search the app is not offline, and editing an earlier request goes on in a new conversation.
- The composer no longer shows an unexplained percentage. When a conversation is almost full, it says so.
- The search on the phone has no keyboard hints, and controls on the phone are high enough for a finger.
