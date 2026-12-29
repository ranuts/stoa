/** Names no layout expects, for the test that opens the pages with them. */
export const LONG = {
  words: "Look at everything that changed in the project since yesterday and list what matters most to the team",
  word: "Qwen3.5-Coder-Next-80B-A3B-Instruct-abliterated-uncensored-heretic-i1-imatrix-Q4_K_M-00001-of-00009",
  path: "packages/inference/src/providers/openrouter/capabilities/__generated__/schemas/stream_guard_settings.fixture.ts",
  fileOnly: "a_single_file_whose_own_name_is_already_far_longer_than_any_row_of_the_window_can_show_in_one_line.snapshot.json",
  command: `cd ~/project${" && python3 my_long_script.py --input_dir=./data_in".repeat(6)}`,
  formula: Array.from({ length: 60 }, (_, i) => `x_{${i + 1}}`).join("+"),
};
