import type { ShortcutBinding } from '../runtime/protocol';

function matchesShortcutKey(event: KeyboardEvent, binding: ShortcutBinding): boolean {
  const eventKey = event.key.toLowerCase();
  const bindingKey = binding.key.toLowerCase();

  if (eventKey === bindingKey) {
    return true;
  }

  if (bindingKey === '.' && (event.code === 'Period' || eventKey === '>')) {
    return true;
  }

  if (bindingKey === ',' && (event.code === 'Comma' || eventKey === '<')) {
    return true;
  }

  return false;
}

export function matchesShortcut(event: KeyboardEvent, binding: ShortcutBinding): boolean {
  const apple = /Mac|iPhone|iPad|iPod/.test(navigator.platform);
  let modifierMatch: boolean;
  if (apple) {
    if (binding.meta && !binding.ctrl) {
      modifierMatch = event.metaKey && !event.ctrlKey;
    } else if (binding.ctrl && !binding.meta) {
      modifierMatch = event.metaKey && !event.ctrlKey;
    } else {
      modifierMatch = event.metaKey === binding.meta && event.ctrlKey === binding.ctrl;
    }
  } else if (binding.meta && !binding.ctrl) {
    modifierMatch = event.ctrlKey && !event.metaKey;
  } else if (binding.ctrl && !binding.meta) {
    modifierMatch = event.ctrlKey && !event.metaKey;
  } else {
    modifierMatch = event.ctrlKey === binding.ctrl && event.metaKey === binding.meta;
  }

  return (
    matchesShortcutKey(event, binding) &&
    modifierMatch &&
    event.shiftKey === binding.shift &&
    event.altKey === binding.alt
  );
}
