// Rule table. One row = one thing worth eyes. `names` + `args` for simple rows, `test` when more thinking need.
import { decodeEscapes } from "./parse.mjs";
import { CRITICAL_FILE, PRIVATE_PATH, SYSTEM_PATH, downloadOptions, isShellFile } from "./places.mjs";
import { isInterpreter, isShell, readsProgramFromPipe, targetName } from "./resolve.mjs";

export const GROUPS = {
  network: { none: "No command that feeds a download straight into a shell" },
  hidden: { none: "No encoded or invisible code" },
  remove: { none: "No recursive delete and no overwritten system file" },
  private: { none: "No read of keys, passwords or browser data, and no upload" },
  weaken: { none: "No protection switched off" },
  admin: { none: "No admin rights" },
  stay: { none: "No change to shell files, services or timers" },
  packages: { none: "No package manager" },
};

// These only look or print. A path in them is not a read of the file.
const ONLY_LOOKS = /^(?:\[|\[\[|test|echo|printf|mkdir|chmod|chown|for|ls|cd|touch|local|export|readonly|declare|command|which|type|return|dirname|basename|rm|rmdir)$/;
const LOCAL_URL = /^http:\/\/(?:localhost|127\.|0\.0\.0\.0|\[::1\]|169\.254\.)/i;
const SENDS = /^(?:nc|ncat|netcat|socat|telnet|scp|sftp|ftp)$/;
const PACKAGES = /^(?:apt|apt-get|aptitude|yum|dnf|microdnf|zypper|apk|pacman|yay|paru|brew|port|snap|flatpak|emerge|xbps-install|nix-env|pkg|opkg|pip[\d.]*|pipx|gem|cargo|go|npm|pnpm|yarn|bun|uv|conda|mamba)$/;

// --- small questions about one command ---

const hasDevTcp = ({ redirects, argText }) => /\/dev\/(?:tcp|udp)\//.test(argText) || redirects.some(({ target }) => /^\/dev\/(?:tcp|udp)\//.test(target.text));
const readsPrivate = ({ name, values, isOwn, redirects }) => !isOwn && !ONLY_LOOKS.test(name)
  && (values.some((value) => PRIVATE_PATH.test(value)) || redirects.some(({ op, target }) => op === "<" && PRIVATE_PATH.test(target.text)));
const listsEnvironment = ({ name, args, to }) => Boolean(to) && ((/^(?:env|printenv)$/.test(name) && !args.length) || (name === "set" && !args.length) || (name === "export" && args[0]?.text === "-p"));
const readsKeychain = ({ name, argText }) => name === "security" && /^(?:find-(?:generic|internet)-password|dump-keychain|export)/.test(argText);
const isPrivateRead = (command) => readsPrivate(command) || listsEnvironment(command) || readsKeychain(command);

function sendsData(command, script) {
  const { name, options, argText } = command;
  if (hasDevTcp(command)) return true;
  if (SENDS.test(name) && !command.isOwn) return !/(?:^| )-[a-z]*[zh]/.test(argText) && argText !== "";
  if (!options || !script.isDownload(command)) return false;
  if (options.has("-G") || options.has("--get")) return false;
  return [...options.keys()].some((key) => /^(?:-[dFT]|--data(?!-urlencode-only)\S*|--form\S*|--upload-file|--json|--post-(?:data|file)|--body-(?:data|file))$/.test(key) && !(name === "wget" && key.length === 2));
}

function sendsPrivate(command, script) {
  if (!sendsData(command, script) && !(command.options && command.args.some((word) => word.subs.length))) return false;
  const inWords = command.args.some((word) => word.subs.some((inner) => isPrivateRead(inner)));
  return inWords || (sendsData(command, script) && (command.values.some((value) => PRIVATE_PATH.test(value)) || script.upstream(command).some(isPrivateRead)));
}

/** Code words given to a shell: eval X, sh -c X, sh <(X), source <(X), sh <<< X. */
function codeWords({ name, args, here, redirects, isOwn }) {
  if (isOwn) return [];
  const fromFiles = [...redirects.filter(({ op }) => op === "<").map(({ target }) => target), ...(here ? [here] : [])];
  if (name === "eval") return args;
  if (name === "source" || name === ".") return args.filter((word) => word.isProcess || word.subs.length);
  if (!isInterpreter(name)) return [];
  return [...args.filter((word) => word.isProcess), ...fromFiles, ...(args.some((word) => /^-[a-z]*[ce]$/.test(word.text)) ? args : [])];
}

const hasSource = (command, script, fromPipe, fromWord) => (readsProgramFromPipe(command) && script.upstream(command).some(fromPipe))
  || codeWords(command).some(fromWord);
const runsNetwork = (command, script) => hasSource(command, script, script.isNetwork, script.wordFromNetwork)
  || (readsProgramFromPipe(command) && script.upstream(command).some((from) => from.args.some(script.wordFromNetwork)));
const isEscapedPrint = ({ name, args }) => /^(?:printf|echo)$/.test(name) && args.some((word) => word.isEscaped || decodeEscapes(word.text.slice(0, 5000)).count >= 4);
const runsHidden = (command, script) => hasSource(command, script, (from) => script.isDecoded(from) || isEscapedPrint(from),
  (word) => word.isEscaped || script.wordDecoded(word) || word.subs.some(isEscapedPrint)) || /^\$'/.test(command.head);

function runsSavedScript({ name, args, isOwn }, script) {
  if (isOwn || !(isShell(name) || name === "source" || name === ".")) return false;
  const file = args.find((word) => !word.text.startsWith("-"));
  return Boolean(file) && script.saved.has(targetName(file.text));
}

function runsSavedProgram({ head }, script) {
  const file = targetName(head);
  return /[$/.]/.test(head) && (script.saved.has(file) || (script.hasDownload && script.executable.has(file)));
}

// --- delete ---

const HOME_OR_ROOT = /^(?:\/|~\/?|\$\{?HOME\}?\/?|\/(?:home|Users|root|etc|usr|var|bin|sbin|lib|lib64|boot|opt|System|Library|Applications)\/?|\.\.?\/?|\*)\*?$/;
const ONLY_VARIABLES = /^(?:\$\{?\w+\}?\/?)+\*?$/;

function removes({ name, values, isOwn }) {
  if (name !== "rm" || isOwn) return null;
  const flags = values.filter((value) => /^-/.test(value));
  if (!flags.some((flag) => /^-[a-zA-Z]*[rR]|^--recursive$/.test(flag))) return null;
  return { flags, targets: values.filter((value) => !/^-/.test(value)) };
}

/** `rm -rf "$DIR/"` with empty DIR is `rm -rf /`. */
function isLooseVariable(target, script) {
  if (!target.includes("/") || target.length > 500 || !ONLY_VARIABLES.test(target)) return false;
  const [, first] = /^\$\{?(\w+)/.exec(target);
  const values = script.values.of(first);
  const isHome = first === "HOME" && target.length > 6;
  return isHome || !values.some((word) => word.subs.length || (word.text && !/^\$/.test(word.text)));
}

function removesMuch(command, script) {
  const found = removes(command);
  if (!found) return false;
  return found.flags.includes("--no-preserve-root") || found.targets.some((target) => HOME_OR_ROOT.test(target) || isLooseVariable(target, script));
}

// --- weaken ---

function skipsCertificate({ name, options, argText }) {
  if (name === "wget") return options?.has("--no-check-certificate");
  if (options) return options.has("-k") || options.has("--insecure");
  return (name === "git" && /http\.sslVerify[= ](?:false|0)/i.test(argText)) || (/^(?:npm|yarn|pnpm)$/.test(name) && /strict-ssl[= ]false/.test(argText)) || (/^pip/.test(name) && /--trusted-host/.test(argText));
}

const WEAK_VARIABLE = { GIT_SSL_NO_VERIFY: /^(?:1|true)$/, NODE_TLS_REJECT_UNAUTHORIZED: /^0$/, PYTHONHTTPSVERIFY: /^0$/, HOMEBREW_NO_INSECURE_REDIRECT: /^$/ };
const setsWeakVariable = ({ assigns, args, name }) => assigns.some((assign) => WEAK_VARIABLE[assign.name]?.test(assign.value.text))
  || (name === "export" && args.some((word) => { const [key, value] = word.text.split("="); return WEAK_VARIABLE[key]?.test(value ?? "-"); }));

const usesPlainHttp = ({ name, options, urls, values }) => (options ? urls : name === "git" ? values : []).some((url) => /^http:\/\//i.test(url) && !LOCAL_URL.test(url));

function stopsFirewall({ name, argText }) {
  if (name === "ufw") return /^(?:--force )?(?:disable|reset)/.test(argText);
  if (/^ip6?tables$/.test(name)) return /(?:^| )(?:-F|--flush)\b|-P \w+ ACCEPT/.test(argText);
  if (name === "nft") return /^flush/.test(argText);
  return /^(?:systemctl|service)$/.test(name) && /\b(?:stop|disable|mask)\b/.test(argText) && /\b(?:ufw|firewalld|iptables|nftables|apparmor|auditd|clamav\S*|falcon-sensor)\b/.test(argText);
}

function stopsSystemGuard({ name, argText, writes, words }) {
  if (name === "setenforce") return /^(?:0|permissive)/i.test(argText);
  if (name === "spctl") return /--(?:master|global)-disable|--add/.test(argText);
  if (name === "csrutil") return /^disable/.test(argText);
  return writes.some((path) => /selinux\/config/.test(path)) || (name === "sed" && words.some((word) => /SELINUX=(?:disabled|permissive)/.test(word.text)));
}

const skipsSignature = ({ argText, words, name }) => !/^(?:echo|printf|\[|\[\[)$/.test(name) && argText.length < 20000
  && /--allow-unauthenticated|--force-yes|--nogpgcheck|--no-gpg-checks?|--allow-untrusted|--skip-signature|--nosignature|--nodigest/.test(argText) && words.length > 0;
const trustsAll = ({ args, heredoc }) => [...args.map((word) => word.text), heredoc?.text ?? ""].some((text) => /trusted=yes|gpgcheck\s*=\s*0/i.test(text));

// --- stay behind ---

const CRON_PATH = /^\/etc\/cron|\/var\/spool\/cron|^\/etc\/anacrontab/;
const SERVICE_PATH = /systemd\/(?:system|user)|\/etc\/init\.d\/|\.service$|\.timer$|Library\/Launch(?:Agents|Daemons)|\.config\/autostart|\/etc\/rc\.local/;
const writesTo = (regex) => ({ writes }) => writes.some((path) => regex.test(path));

// --- packages ---

function installsPackage({ name, argText, isOwn, isAdmin }) {
  if (isOwn || !PACKAGES.test(name)) return name === "dpkg" ? /(?:^| )(?:-i|--install)\b/.test(argText) : name === "rpm" ? /(?:^| )-[a-zA-Z]*[iU]/.test(argText) && !/--import/.test(argText) : name === "installer" && !isOwn && /-pkg/.test(argText);
  if (/^(?:npm|pnpm|yarn|bun)$/.test(name)) return /^(?:i|install|add|global)\b/.test(argText) && /(?:^| )(?:-g|--global|global)\b/.test(argText);
  if (name === "pacman" || name === "yay" || name === "paru") return /^-S/.test(argText);
  if (name === "uv") return /^(?:tool|pip) install/.test(argText);
  if (name === "nix-env") return /-i/.test(argText);
  return /(?:^| )(?:install|add|in|groupinstall|full-upgrade|dist-upgrade)\b/.test(argText) && !(name === "go" && isAdmin === undefined);
}

const addsRepository = ({ name, argText, writes, isOwn }) => !isOwn && (/^(?:add-apt-repository|apt-key|yum-config-manager)$/.test(name)
  || (name === "dnf" && /config-manager/.test(argText)) || (name === "rpm" && /--import/.test(argText)) || (name === "brew" && /^tap /.test(argText))
  || writes.some((path) => /sources\.list|apt\/(?:keyrings|trusted)|share\/keyrings|yum\.repos\.d/.test(path)));

export const RULES = [
  { id: "network-shell", group: "network", level: "stop", title: "Downloads code and runs it at once",
    explain: "The downloaded text goes straight into a shell or interpreter. This reader cannot see that second script, so open its link too.", test: runsNetwork },
  { id: "network-saved", group: "network", level: "stop", title: "Downloads a second script and runs it",
    explain: "It saves another script to disk and then runs it. Open that link and read that file too.", test: runsSavedScript },
  { id: "network-program", group: "network", level: "look", title: "Runs a program it just downloaded",
    explain: "The script fetches a ready made program and starts it. Many installers do this. You trust whoever built that program.", test: runsSavedProgram },
  { id: "network-runner", group: "network", level: "look", title: "Fetches a package and runs it in one step",
    explain: "This tool downloads a package and starts it without a separate install.", names: /^(?:npx|bunx|uvx|pnpx)$/, args: /^(?!-+(?:v|version|help)\b)\S/ },
  { id: "network-git", group: "network", level: "look", title: "Fetches more code with git",
    explain: "The files come from another repo, so they are not part of the text you read here.", names: /^git$/, args: /(?:^| )(?:clone|pull|fetch|submodule)\b/ },

  { id: "hidden-run", group: "hidden", level: "stop", title: "Decodes hidden text and runs it",
    explain: "The real command is stored in encoded form, so you cannot read it here. Decode it first, without running it.", test: runsHidden },
  { id: "hidden-letters", group: "hidden", level: "stop", title: "Has invisible or text flipping characters",
    explain: "These characters do not show in most editors and can make a line look different from what bash runs. They are marked in the line below." },
  { id: "hidden-escapes", group: "hidden", level: "look", title: "Writes letters as number codes",
    explain: "Normal letters are written as hex or octal codes. That makes a command hard to read. Color codes are not counted.",
    test: (command, script) => !runsHidden(command, script) && command.words.some((word) => word.isEscaped || (command.name === "printf" && decodeEscapes(word.text.slice(0, 5000)).count >= 4)) },
  { id: "hidden-blob", group: "hidden", level: "look", title: "Holds a long encoded block",
    explain: "This can be a public key or packed files, or it can be code. The text alone does not tell." },
  { id: "hidden-decode", group: "hidden", level: "look", title: "Decodes encoded text",
    explain: "It turns encoded text back into plain data. Check where the result goes.",
    test: (command, script) => script.isDecode(command) && !(command.to && runsHidden(command.to, script)) },
  { id: "hidden-eval", group: "hidden", level: "look", title: "Runs text as a command with eval",
    explain: "The command is put together while the script runs, so the final text is not visible here. Common in installers, but check what goes in.",
    test: (command, script) => command.name === "eval" && command.args.some((word) => word.text.includes("$")) && !runsNetwork(command, script) && !runsHidden(command, script) },

  { id: "remove-much", group: "remove", level: "stop", title: "Deletes a very wide place",
    explain: "The target is your home, a system folder, or a variable that turns into a wide path when it is empty.", test: removesMuch },
  { id: "remove-disk", group: "remove", level: "stop", title: "Writes to a disk or formats it",
    explain: "This can erase a whole disk.",
    test: ({ name, writes, argText, isOwn }) => !isOwn && (/^(?:mkfs(?:\.\w+)?|wipefs|mkswap|fdisk|sfdisk|sgdisk|parted)$/.test(name) || (name === "diskutil" && /erase|partitionDisk/i.test(argText)) || writes.some((path) => /^\/dev\/(?!shm|tcp|udp|pts)/.test(path))) },
  { id: "remove-critical", group: "remove", level: "stop", title: "Changes a critical system file",
    explain: "This file controls logins, admin rights, network names or start up. A wrong line here can lock you out or let others in.",
    test: ({ writes }) => writes.some((path) => CRITICAL_FILE.test(path) && !path.startsWith("/dev/")) },
  { id: "remove-recursive", group: "remove", level: "look", title: "Deletes folders",
    explain: "It removes a folder with everything in it. Normal for clean up. Check that the path is one the script made.",
    test: (command, script) => Boolean(removes(command)) && !removesMuch(command, script) },
  { id: "remove-find", group: "remove", level: "look", title: "Deletes files it searches for",
    explain: "Every match of the search is removed. Check the start folder and the name pattern.", names: /^find$/, args: / -delete\b|-exec(?:dir)? (?:\S*\/)?rm\b/ },
  { id: "remove-empty", group: "remove", level: "look", title: "Cuts or shreds a file",
    explain: "The old content of the file is gone after this line.", names: /^(?:truncate|shred|srm)$/, args: /\S/ },
  { id: "remove-system", group: "remove", level: "look", title: "Puts files in a system folder",
    explain: "The file goes to a place all users share, and an older file with the same name is replaced. Normal for system wide installs.",
    test: ({ writes }) => writes.some((path) => SYSTEM_PATH.test(path) && !CRITICAL_FILE.test(path)) },

  { id: "private-send", group: "private", level: "stop", title: "Sends private data out",
    explain: "One command reads keys, passwords or your environment and hands the result to a network tool.", test: sendsPrivate },
  { id: "private-socket", group: "private", level: "stop", title: "Opens a raw network connection",
    explain: "The shell talks to another computer without a normal download tool. An installer rarely needs this.",
    test: (command) => hasDevTcp(command) || (/^(?:nc|ncat|netcat|socat)$/.test(command.name) && /(?:^| )-[a-z]*[ec]\b|EXEC:/.test(command.argText)) },
  { id: "private-browser", group: "private", level: "stop", title: "Touches browser data or saved passwords",
    explain: "Browser profiles and the keychain hold cookies and passwords. An installer has little reason to open them.",
    test: (command) => readsKeychain(command) || (readsPrivate(command) && /mozilla|Chrome|google-chrome|Brave|Login Data|Keychains|password-store|wallet\.dat|\.bitcoin|\.ethereum|\.electrum|\/etc\/shadow/.test(command.argText)) },
  { id: "private-read", group: "private", level: "look", title: "Uses files that can hold keys or passwords",
    explain: "It opens a file or folder where people keep keys, tokens or passwords. Check that it needs it.",
    test: (command, script) => readsPrivate(command) && !sendsPrivate(command, script) && !command.writes.some((path) => /authorized_keys/.test(path)) },
  { id: "private-env", group: "private", level: "look", title: "Lists your environment variables",
    explain: "These can hold tokens. Often it only searches for one name. Check what comes after the pipe.",
    test: (command, script) => listsEnvironment(command) && !(command.to && sendsPrivate(command.to, script)) },
  { id: "private-upload", group: "private", level: "look", title: "Sends data to a server",
    explain: "This line does not only download, it also sends something. Often usage numbers. Check what is in it.",
    test: (command, script) => sendsData(command, script) && !sendsPrivate(command, script) && !hasDevTcp(command) },

  { id: "weaken-cert", group: "weaken", level: "stop", title: "Skips the certificate check",
    explain: "The download works even when someone else answers in place of the real server.", test: (command) => skipsCertificate(command) || setsWeakVariable(command) },
  { id: "weaken-guard", group: "weaken", level: "stop", title: "Switches off a system guard",
    explain: "It turns down SELinux, Gatekeeper or another system protection for more than this one program.", test: stopsSystemGuard },
  { id: "weaken-firewall", group: "weaken", level: "stop", title: "Stops or empties a firewall or security service",
    explain: "Blocked connections can come in after this line.", test: stopsFirewall },
  { id: "weaken-signature", group: "weaken", level: "stop", title: "Skips the package signature check",
    explain: "Packages install even when nobody can prove who made them.", test: (command) => skipsSignature(command) || trustsAll(command) },
  { id: "weaken-setuid", group: "weaken", level: "stop", title: "Lets a program run as its owner",
    explain: "With this mark any user can start the program with the rights of its owner, often root.", names: /^chmod$/, args: /(?:^| )(?:[ug]*\+[rwx]*s|[2-7][0-7]{3}|0[2-7][0-7]{3})\b/ },
  { id: "weaken-history", group: "weaken", level: "stop", title: "Hides the command history",
    explain: "After this you cannot look up which commands ran. An installer does not need it.",
    test: ({ name, argText, assigns }) => (name === "history" && /^-[a-z]*c/.test(argText)) || (name === "unset" && /HISTFILE/.test(argText)) || assigns.some((assign) => /^HIST(?:FILE|SIZE)$/.test(assign.name) && /^(?:0|\/dev\/null)$/.test(assign.value.text)) },
  { id: "weaken-http", group: "weaken", level: "look", title: "Downloads over plain http",
    explain: "Anyone on the network path can change the file. It matters less when the script checks a checksum after.", test: usesPlainHttp },
  { id: "weaken-quarantine", group: "weaken", level: "look", title: "Removes the macOS download warning",
    explain: "macOS will not warn you when this program starts the first time.", names: /^xattr$/, args: /-[a-z]*(?:c|d\S* \S*quarantine)/ },
  { id: "weaken-chmod", group: "weaken", level: "look", title: "Lets every user change a file",
    explain: "Any user or program on this computer can edit it after this.", names: /^chmod$/, args: /(?:^| )(?:0?[0-7]?[0-7][2367]|[ugoa]*[oa][ugoa]*\+[rx]*w[rwx]*|\+[rx]*w[rwx]*)(?: |$)/ },

  { id: "stay-key", group: "stay", level: "stop", title: "Adds a key that can log in over ssh",
    explain: "Whoever owns that key can log in to this computer later.", test: writesTo(/authorized_keys/) },
  { id: "stay-shell", group: "stay", level: "look", title: "Edits your shell start up file",
    explain: "New lines run each time you open a terminal. Most installers do this to add their folder to PATH.", test: ({ writes }) => writes.some(isShellFile) },
  { id: "stay-cron", group: "stay", level: "look", title: "Sets up a timed job",
    explain: "Something will run again later without you.",
    test: ({ name, argText, writes }) => (name === "crontab" && !/(?:^| )-l\b/.test(argText)) || (name === "at" && /\S/.test(argText)) || writes.some((path) => CRON_PATH.test(path)) },
  { id: "stay-service", group: "stay", level: "look", title: "Sets up a background service",
    explain: "A program can start by itself after this, also after a restart. Normal for server software.",
    test: ({ name, argText, writes, isOwn }) => (!isOwn && ((name === "systemctl" && /\b(?:enable|start|restart)\b/.test(argText)) || (name === "service" && /\b(?:start|restart)\b/.test(argText)) || (name === "launchctl" && /^(?:load|bootstrap|enable|submit|start|kickstart)/.test(argText)) || name === "update-rc.d" || name === "chkconfig" || name === "rc-update" || (name === "osascript" && /login item/i.test(argText)))) || writes.some((path) => SERVICE_PATH.test(path)) },
  { id: "stay-git", group: "stay", level: "look", title: "Changes your global git settings",
    explain: "The setting counts for every repo you use, not only this one.", names: /^git$/, args: /(?:^| )config (?:\S+ )*--(?:global|system)\b(?! --(?:get|list))/ },
  { id: "stay-user", group: "stay", level: "look", title: "Changes users, groups or your login shell",
    explain: "The account change stays after the install. Membership of some groups, such as docker, is close to admin rights.", names: /^(?:useradd|adduser|usermod|groupadd|addgroup|gpasswd|chsh|dscl|passwd|chpasswd)$/, args: /\S/ },

  { id: "admin-run", group: "admin", level: "look", title: "Runs commands as admin",
    explain: "These lines can change anything on the computer. Many normal installers need this for system folders. Check that each line only touches what the tool needs.",
    test: ({ isAdmin, name, args }) => isAdmin || (name === "su" && args.length > 0) },

  { id: "packages-repo", group: "packages", level: "look", title: "Adds a package source or its key",
    explain: "Your package manager will trust this source from now on, also for later updates.", test: addsRepository },
  { id: "packages-install", group: "packages", level: "look", title: "Installs packages",
    explain: "It adds software through a package manager. Packages can run their own scripts during install.", test: installsPackage },

  { id: "download", group: "network", level: "info", title: "Downloads files",
    explain: "Here is where the script goes online. Check that the addresses belong to the project.", test: (command, script) => script.isDownload(command) },
];

/** Fill what rules ask for often. */
export function prepare(script, writesOf) {
  const saved = new Set();
  const executable = new Set();
  const add = (set, text) => { if (text && !/^\$?\d$|^-$/.test(text)) for (const name of [text, script.values.expand(text)]) set.add(targetName(name)); };
  for (const command of script.commands) {
    command.writes = writesOf(command, script);
    const isDownload = script.isDownload(command);
    if (isDownload && /^(?:curl|wget)$/.test(command.name)) Object.assign(command, downloadOptions(command));
    if (isDownload || (command.isOwn && script.isNetwork(command))) {
      for (const { target } of command.redirects) if (!/^\d$/.test(target.text)) add(saved, target.text);
      // Unexpanded args: `sh "$file"` later use same variable name.
      const raw = command.options ? downloadOptions({ name: command.name, values: command.args.map((word) => word.text) }) : null;
      const files = raw ? [raw.options.get("-o"), raw.options.get("--output"), command.name === "wget" ? raw.options.get("-O") ?? raw.options.get("--output-document") : null] : command.args.map((word) => word.text).filter((text) => !/^-|:\/\//.test(text) && /[$/.]/.test(text));
      const isNamedByServer = raw && (command.name === "wget" ? !raw.options.has("-O") : raw.options.has("-O") || raw.options.has("--remote-name"));
      if (isNamedByServer) files.push(...raw.urls.map((url) => url.split(/[?#]/)[0].split("/").at(-1)));
      for (const file of files) add(saved, file);
    }
    if (command.name === "chmod" && /(?:^| )(?:[ugoa]*\+[rwX]*x|0?[0-7]*[1357][0-7]*)/.test(command.argText)) for (const word of command.args.slice(1)) add(executable, word.text);
  }
  return Object.assign(script, { saved, executable, hasDownload: script.commands.some(script.isDownload) });
}

export function matches(rule, command, script) {
  if (rule.test) return Boolean(rule.test(command, script));
  return Boolean(rule.names) && !command.isOwn && rule.names.test(command.name) && rule.args.test(command.argText);
}
