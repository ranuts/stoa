# Clearer feedback and calmer pages on the phone

## What changed

- **Notices** appear over the title of the page on a phone, not over its content. Only one that says something did not
  work has a dot, in red; whoever shows the notice says so (`ShowNotice`, `PhoneReport.isFailure`), its words do not.
- **Undo** says what is happening on the row of the file: "Undoing…", then "Undone". The computer tells the phone which
  files were put back (`WorkActions.undone`).
- **A separate copy** says "Merging…" or "Discarding…" until the computer reports back. A restarted
  computer knows nothing of earlier requests, so the phone stops waiting for them.
- **The page of changes** is only as high as what it holds, and shows the lines each file gained and lost. The computer
  counts them (`MessageWork.files[].lines`), since the phone may get only a part of a long change. There is
  no count when it is not known what a file held before.
- **The list of terminal conversations** is as low as its entries, without a filter, up to eight of them.
- **With the keyboard open**, one tap is enough for a button: lists that hold text fields no longer use the first tap
  only to close the keyboard.
- The buttons of the page of changes have one size and line up with the files.
