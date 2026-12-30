# CloneWorthy tools

Free browser tools. Use them before you run code from stranger repo.

Live page: https://gauravratnawat.github.io/cloneworthy-tools/

## Tools

* `repo-check/` Paste GitHub repo. See files that run code on install or on open. Plus license, age, upkeep.
* `install-script/` Paste script behind `curl | bash`. See lines with sudo, delete, downloads, shell change.
* `sandbox/` Pick repo, stack, limits. Get Docker commands. Box run away from your files, keys, network.

## Run local

Need small local server. Module scripts no work from plain file open.

```bash
python3 -m http.server 8000
```

Open `http://localhost:8000/`.

## Tests

Need Node.

```bash
npm test
```

## Safety note

No tool here promise code is safe. Tools show you where to look.

Sandbox builder never run repo code. It only print Docker commands for you. You copy commands, you run Docker on your machine.

## Origin

Made by CloneWorthy. CloneWorthy run trending GitHub repos and show what happen: https://gauravratnawat.com/cloneworthy/
