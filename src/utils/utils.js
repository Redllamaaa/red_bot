export function truncate(str, maxLength) {
  if (typeof str !== "string" || str.length <= maxLength) return str;
  return `${str.slice(0, Math.max(0, maxLength - 1))}…`;
}

/** Replaces `{name}` placeholders; unknown ones are left as typed. */
export function fillTemplate(template, vars) {
  return template.replace(/\{(\w+)\}/g, (m, k) => vars[k] ?? m);
}

/**
 * The invoked subcommand's options as a flat { name: value } object.
 * Subcommand interactions only: top-level options and subcommand groups aren't read.
 */
export const optionMap = (interaction) =>
  Object.fromEntries(
    (interaction.options.data[0]?.options ?? []).map((o) => [o.name, o.value]),
  );
