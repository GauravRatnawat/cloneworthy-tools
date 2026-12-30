// Which files a command write or touch, and which options curl and wget got.

export const SHELL_FILE = /(?:^|[/}])\.(?:bashrc|bash_profile|bash_login|bash_logout|bash_aliases|profile|zshrc|zprofile|zshenv|zlogin|kshrc|inputrc)\b|config\.fish|fish\/conf\.d|\/etc\/(?:profile|bash\.bashrc|bashrc|zsh|environment)\b/;
const SHELL_FILE_VARIABLE = /^\$\{?\w*(?:profile|rcfile|shell_?rc|(?:bash|zsh|fish)_?(?:config|rc))\w*\}?$/i;
export const SYSTEM_PATH = /^\/(?:etc|usr|bin|sbin|lib\w*|boot|opt|System|Library)(?:\/|$)/;
export const CRITICAL_FILE = /^\/etc\/(?:passwd|shadow|group|sudoers|hosts|ld\.so\.preload|pam\.d|ssh\/)|^\/boot\/|^\/dev\/(?:sd|hd|vd|nvme|disk|rdisk|mmcblk|mem)/;
const PRIVATE_HOME = String.raw`\.(?:ssh|aws|azure|gnupg|kube|netrc|git-credentials|npmrc|pypirc|password-store|bash_history|zsh_history|docker\/config\.json|config\/(?:gh|gcloud)|bitcoin|ethereum|mozilla|electrum)(?![\w.-])`;
export const PRIVATE_PATH = new RegExp(String.raw`(?:^|[/}@=])${PRIVATE_HOME}|\bid_(?:rsa|ed25519|ecdsa|dsa)(?!\.pub)\b|(?:^|[/@])\.env(?:\.(?:local|production|prod|development))?$|wallet\.dat|Google\/Chrome|google-chrome|BraveSoftware|Login Data|Library\/Keychains|\/etc\/shadow`);

export const isShellFile = (path) => SHELL_FILE.test(path) || SHELL_FILE_VARIABLE.test(path);

const plainArgs = (values) => values.filter((value) => value && !value.startsWith("-"));

/** Files this command change. */
export function writesOf(command, script) {
  const { name, values, redirects, isOwn } = command;
  const paths = redirects.filter(({ op }) => op.includes(">") && op !== "<>")
    .map(({ target }) => script.values.expand(target.text))
    .filter((path) => path && !/^(?:\d+|-)$/.test(path) && !/^\/dev\/(?:null|stdout|stderr|tty|fd)/.test(path));
  if (isOwn) return paths;
  const plain = plainArgs(values);
  if (name === "tee" || name === "truncate" || name === "touch") return [...paths, ...plain];
  if ((name === "sed" || name === "perl") && values.some((value) => /^-\w*i|^--in-place/.test(value))) return [...paths, ...plain.slice(1)];
  if (/^(?:cp|mv|ln|install|gcp|ginstall)$/.test(name) && plain.length > 1) {
    const at = values.findIndex((value) => value === "-t");
    return [...paths, at === -1 ? plain.at(-1) : values[at + 1] ?? ""];
  }
  if (name === "dd") return [...paths, ...values.filter((value) => value.startsWith("of=")).map((value) => value.slice(3))];
  return paths;
}

const CURL_VALUES = "AbcCdDeEFhHKmoPQrtTuUwxXyYz";
const WGET_VALUES = "OoaeitTwQPUlABDIX";

/** Split curl or wget options: -fsSLk give f,s,S,L,k. -o file give value. */
export function downloadOptions({ name, values }) {
  const takesValue = name === "wget" ? WGET_VALUES : CURL_VALUES;
  const options = new Map();
  const urls = [];
  for (let at = 0; at < values.length; at += 1) {
    const value = values[at];
    if (value.startsWith("--")) {
      const [key, inline] = value.split(/=(.*)/s);
      const isNextValue = inline === undefined && /^--(?:output|data\S*|form\S*|upload-file|header|user|request|url|post-\w+|output-document|retry\S*|proto\S*|connect-timeout|max-time|cacert|cert|write-out|user-agent|tlsv?\S*max)$/.test(key);
      options.set(key, inline ?? (isNextValue ? values[at += 1] ?? "" : ""));
      if (key === "--url") urls.push(options.get(key));
    } else if (/^-./.test(value)) {
      for (let letter = 1; letter < Math.min(value.length, 40); letter += 1) {
        const flag = value[letter];
        if (!takesValue.includes(flag)) { options.set(`-${flag}`, ""); continue; }
        options.set(`-${flag}`, value.slice(letter + 1) || (values[at += 1] ?? ""));
        break;
      }
    } else urls.push(value);
  }
  return { options, urls };
}
