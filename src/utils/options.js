/** The invoked subcommand's options as a flat { name: value } object. */
export const optionMap = (interaction) =>
  Object.fromEntries(
    (interaction.options.data[0]?.options ?? []).map((o) => [o.name, o.value]),
  );
