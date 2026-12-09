import { errorMessage } from './cobot.js';

export function node(tag, className, value) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (value !== undefined) element.textContent = value;
  return element;
}

function identity(value) {
  return value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

export function memberPicker(root, client, { select, onEdit, onError }) {
  const input = root.querySelector('#ct-member');
  const list = root.querySelector('#ct-matches');
  const feedback = root.querySelector('#ct-search-status');
  let chosen = null;
  let timer;
  let request;
  let matches = [];
  let active = -1;
  let busy = false;

  function close() {
    clearTimeout(timer);
    request?.abort();
    request = null;
    matches = [];
    active = -1;
    list.replaceChildren();
    list.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    feedback.textContent = '';
  }

  function setMember(member, focus = false) {
    close();
    chosen = member;
    input.value = member?.name ?? '';
    if (focus) input.focus();
  }

  function choose(index) {
    const match = matches[index];
    if (busy || !match || match.reason) return;
    if (select(match.member)) setMember(match.member, true);
    else setMember(chosen, true);
    onEdit(false);
  }

  function show(results) {
    const names = new Map();
    for (const member of results) {
      const key = identity(member.name);
      const group = names.get(key) ?? [];
      group.push(member);
      names.set(key, group);
    }
    matches = results.map(member => {
      const group = names.get(identity(member.name));
      const distinguishable = group.length === 1 || (member.company && group
        .filter(candidate => identity(candidate.company) === identity(member.company)).length === 1);
      const reason = !distinguishable ? 'Same name. Verify the member in Cobot.'
        : !member.individual ? 'Team membership. Check with the billing owner.' : '';
      return { member, reason };
    });
    for (const [index, { member, reason }] of matches.entries()) {
      const option = node('li', 'ct-option');
      option.id = `ct-match-${index}`;
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', 'false');
      option.setAttribute('aria-disabled', String(!!reason));
      option.append(node('span', 'ct-option-name', member.name));
      if (member.company) option.append(node('span', 'ct-muted', member.company));
      if (reason) option.append(node('span', 'ct-muted', reason));
      option.addEventListener('pointerdown', event => event.preventDefault());
      option.addEventListener('click', () => choose(index));
      list.append(option);
    }
    list.hidden = !matches.length;
    input.setAttribute('aria-expanded', String(!!matches.length));
    feedback.textContent = matches.length ? `${matches.length} matching members.` : 'No current members found.';
  }

  input.addEventListener('input', () => {
    close();
    onEdit(!!chosen);
    const query = input.value.trim();
    if (!query) return;
    feedback.textContent = 'Searching…';
    timer = setTimeout(async () => {
      const controller = new AbortController();
      request = controller;
      try {
        const results = await client.search(query, controller.signal);
        if (request === controller) show(results);
      } catch (error) {
        if (request !== controller) return;
        feedback.textContent = errorMessage(error, 'Member search is unavailable. Edit the search to try again.');
        onError(error);
      }
    }, 250);
  });

  input.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      setMember(chosen);
      onEdit(false);
    } else if (['ArrowDown', 'ArrowUp'].includes(event.key) && matches.length) {
      event.preventDefault();
      const direction = event.key === 'ArrowDown' ? 1 : -1;
      const start = active < 0 && direction < 0 ? 0 : active;
      for (let step = 1; step <= matches.length; step++) {
        const index = (start + direction * step + matches.length * 2) % matches.length;
        if (matches[index].reason) continue;
        list.children[active]?.setAttribute('aria-selected', 'false');
        active = index;
        const option = list.children[active];
        option.setAttribute('aria-selected', 'true');
        input.setAttribute('aria-activedescendant', option.id);
        option.scrollIntoView({ block: 'nearest' });
        break;
      }
    } else if (event.key === 'Enter') {
      event.preventDefault();
      choose(active);
    }
  });

  input.addEventListener('blur', () => {
    close();
    if (chosen) input.value = chosen.name;
    onEdit(false);
  });

  return {
    setMember,
    setDisabled(disabled) {
      busy = disabled;
      if (disabled && !input.disabled) close();
      input.disabled = disabled;
    },
  };
}
