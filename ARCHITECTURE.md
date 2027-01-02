# Architecture

Diese Datei beschreibt die Architektur von Cogno. Sie ist die einzige Quelle
der Wahrheit; wo Code ihr widerspricht, ist der Code falsch oder die Datei
wird geändert — nicht stillschweigend beides nebeneinander gelassen.

Der Code liegt vollständig unter `shared/`, `platform/`, `core/`,
`features/` und `bootstrap/`; die Schichtregeln erzwingt `pnpm lint:architecture`.

---

## 1. Entscheidungen (fest)

1. **Ein Build.** Features sind ein Laufzeit-Array, keine Build-Varianten.
2. **`advanced/` ist Cogno.** Was ein normales Terminal zu Cogno macht, ist nicht
   abschaltbar — es muss extrem robust sein. Abschaltbarkeit war das falsche
   Mittel für das richtige Ziel.
3. **Degradation ist Pflicht, Abschaltung ist Produktentscheidung.** Zwei
   unabhängige Eigenschaften, nicht zwei Ebenen.
4. **Zwei Begriffe: Core und Feature.** Der Ordner entscheidet: was in
   `features/` liegt, ist ein Feature und hat `mode: "on" | "off"`; was
   keinen `mode` braucht, liegt in `core/` und ist immer an. Ein Feature
   ohne `mode` gibt es nicht. Laufzeitfehler und Degradation sind Status,
   keine weiteren Modi.
   Das Schema kennt nur `on | off`; der Config-Reader liest die Werte
   `hidden` und `visible` aus bestehenden Dateien als `on`.
5. **Schichten als Ordner mit Pfadregeln**, keine zusätzlichen Pakete.
6. **Kommandodaten: Erfassung und Nutzung sind getrennt.** Ein
   **Recorder** schreibt, was die Shell meldet (welches Kommando, wann, wo, in
   welchem Shell-Kontext, mit welchem Ergebnis) nur in die Datenbank — er
   kennt keinen Konsumenten. History, Autocomplete und künftige Sichten
   (Statistik) lesen über eine gemeinsame Abfrage-API und besitzen keine
   Tabellen. Siehe 2.4.
7. **Notification-Dispatch ist Core (Workbench)**, die Übersicht ist ein
   Feature. Der Dispatch braucht Layout-Identität, Fokus und Seitenleiste —
   er ist deshalb Workbench, nicht `core/infrastructure/`. Eine Meldung hat
   eine **Quelle** (Terminal, Coding-Agents, Fehler) mit **Ereignissen** und
   geht an **Kanäle** (App-Toast, OS, Tab-Badge). Welche Ereignisse melden,
   steht je Quelle in der Config (`notification.source.<quelle>.<ereignis>.enabled`);
   wohin, steht einmal global (`notification.channel.<kanal>.enabled`). Eine
   Quelle nennt nie einen Kanal. Quellen sind Contributions
   (`notificationSources`, Abschnitt 6): Core setzt Schema, Defaults, Doku
   und die Settings-Seite daraus zusammen und kennt kein Ereignis selbst;
   Terminal und Fehler melden sich als Core-Quellen auf demselben Weg an.
   Bedient wird das wie jede andere Einstellung im Settings-Panel der
   Workbench (5), das in die Config schreibt; kein Feature hat eigene
   Notification-Schalter.
8. **Toter Code raus.** Code ohne Konsumenten wird entfernt, nicht
   für später aufbewahrt.
9. Nightly-Kanal: nicht Teil dieser Architektur.
10. **Wessen Fakt ist es?** Der Core besitzt Fakten über Sitzung und
    Workbench. Ein Feature besitzt Fakten über seine eigene Domäne und
    ermittelt sie selbst — über `platform/` für Kontextfreies (HTTP, Opener,
    Clipboard) und über die API für alles im Sitzungskontext (Kommandos im
    cwd, Pfade, Dateien), nie über Session- oder Terminal-Interna. Ein Fakt
    mit zweitem Konsumenten wandert ins Modell (siehe 2.2).

---

## 2. Das Modell

Cogno ist dreierlei: eine **Maschine** (Terminal), eine Schicht, die den
Bytestrom plus OSC in ein **Modell** übersetzt (Kommandos, Eingabezeile, cwd,
Shell-Kontext, Capabilities), und **Konsumenten**, die dieses Modell lesen und
teilweise zurückschreiben.

Das Modell ist die Architektur. Ereignisse bauen es auf, Abfragen lesen es,
Ports schützen die Außengrenze. Hexagonal gilt an der Außengrenze (Platform,
Features), nicht als Gesamtmodell — die Domäne ist dafür zu dünn.
Ereignisgesteuert gilt für die Richtung Shell → Cogno, nicht als Alleinmittel —
Konsumenten entstehen lazy und müssen ziehen können.

### 2.1 Schichten

```
shared/              allgemeine, frameworkfreie Bausteine und Domänenmodelle; keine Verträge
  domain/            Domänenmodelle und reine Logik (Shell-Kontext, Pfadadapter, Benachrichtigungen, …)
  support/           reine Hilfsfunktionen
  ui/                generische UI-Bausteine
platform/            Tauri-Grenze; kein Produktwissen
core/                das Produkt, immer an
  api/               das Protokoll zwischen Core und Features, in beide Richtungen — nur Verträge (Abschnitt 3)
    contributions/   was Features beitragen (Manifest, Code, Side-Menu-Lifecycle, Notification-Quellen)
  infrastructure/    Config, Theming, DB-Bridge, Migrations-Runner, Fehler, Logging, Pfade, Bus, Keybind-Parser
  terminal/          die Maschine: pty, renderer, byte-I/O, resize
  command-log/       Kommandodaten: Schema, Migrationen, Schreib- und Abfrage-API
  session/           Session-Host, Modell und sitzungsgebundene Konsumenten
  workbench/         übergreifend; besitzt die Sessions; implementiert die meisten API-Verträge
    api-adapters/    Implementierungen der API-Verträge, die Session und Workbench zusammensetzen
features/            das Produkt, abschaltbar
bootstrap/           Kompositionswurzel — kennt alle, niemand hängt daran
```

Zwei Fragen ordnen die oberste Ebene: *Kennt der Code die laufende
Anwendung — ihre Sitzungen, ihr Layout, ihre Fenster, ihre Features?*
(`shared/` und `platform/`: nein) und *Ist er abschaltbar?* (nur
`features/`). Alles, was die Anwendung kennt und immer an ist, liegt in
`core/` — auch die Maschine: xterm-Renderer, Ack-Flow-Control und
ConPTY-Handling sind Cogno-Code, nur der unterste.

**Shared** trägt allgemeine, frameworkfreie Bausteine **und
Domänenmodelle**, die mehrere Schichten teilen (Shell-Kontext, Pfadadapter,
Benachrichtigungsmodell, Aktionen, Terminal-Suche); schwere Logik soll nicht zweimal
existieren. Domänenwissen ist erlaubt, Wissen über die *laufende* Anwendung
nicht: keine Services, kein Zustand, keine Verträge zwischen Core und
Features. Drei Grenzen halten das sauber:

1. **Keine Abhängigkeit nach innen.** `shared/` importiert nichts aus
   `platform/`, `core/`, `features/` oder `bootstrap/`.
2. **Keine Fremdtechnik.** Kein Tauri, kein xterm; in `shared/domain` und
   `shared/support` auch kein Angular und kein RxJS.
3. **Kein Vertrag zwischen Core und Features.** Was dort liegt, ist für sich
   allgemein und an keinen Aufrufer gebunden — man muss es verstehen können,
   ohne zu wissen, wer es benutzt. Ports, die der Core implementiert und
   Features benutzen, und Contributions, die Features erfüllen und der Core
   liest, sind das Protokoll und liegen in `core/api/`. Was nur eine Schicht
   oder ein Feature braucht, liegt dort, nicht in `shared/`. Ausnahme:
   Bausteine, die appweit gleich aussehen sollen (Spinner, Ladebalken), liegen
   in `shared/ui`, auch mit nur einem Nutzer.

**Infrastructure** ist alles, was jede Schicht braucht und was selbst weder
eine Sitzung noch das Layout kennt. Test: braucht der Code eine `sessionId`
oder die Tab-/Pane-Struktur? Nein — und würden Session, Workbench und
Command-Log ihn alle brauchen? Ja. Drin: Config (Datei, Plattform-Defaults,
Hot-Reload, Zod-Validierung mit Diagnosen, CLI-Overrides, Zusammenführen der
Feature-Schemas), Theming als Werte (angewendet in Terminal und Workbench),
Datenbank-Bridge und Migrations-Runner mit Checksummen, Recovery,
WAL-Checkpoint, Fehlerbehandlung und Logging, Pfade (exe, home, config, db,
log), Keybind-Parser und Tastaturlayouts (die Ausführung ist Workbench),
dazu `ActionKeybindingPort`: Session und Workbench zeigen Tastenkürzel an,
kennen tut sie nur die Workbench, die ihn implementiert.
Der App-Bus gehört nicht dazu: ihn benutzt nur die Workbench, deshalb liegt
er in `core/workbench/bus/`. Nicht drin: `command-log/` (Produktdaten mit eigenem Schema; es
*benutzt* die DB-Bridge) und Feature-Tabellen/-Migrationen (gehören dem
Feature; Infrastructure stellt nur den Runner). `terminal/` importiert
Infrastructure nicht.

Kern und Kompositionswurzel sind getrennte Ordner, weil sie entgegengesetzte
Rollen haben: `core/` kennt keine Features, `bootstrap/` kennt alle und wird
von niemandem importiert. Nur so zeigt der Pfeil zu `features/` in die
richtige Richtung.

**Terminal** ist die Maschine: PTY, xterm-Renderer, Byte-I/O, Größe, Fokus,
Theme, Buffer-Zugriff, Marker-/Decoration-API und rohe Sequenz-Hooks. Sie kennt
keinen der Begriffe Kommando, Prompt, cwd, Shell-Kontext, Capability oder
History und importiert weder Config noch `core/`. Der Test: aus ihr allein
ließe sich ein Terminal ohne Cogno bauen. Schnittstelle nach oben — rein:
`write`, `resize`, `focus`, `attach(element)`/`detach()`, `setOptions`,
`dispose`; raus: Ausgabe-Bytes, OSC/CSI-Hooks, Cursor-/Größen-/Fokus-/
Selektions-/Scroll-/Alt-Screen-Änderungen, PTY-Exit; Zugriff: Buffer lesen,
Marker, Decorations. **Das Basis-Terminal ohne Zauber.** Dateien in
`core/terminal/`: `pty.ts`, `renderer.ts`, die Handler `pty`, `resize`, `cursor`,
`mouse`, `selection`, `scroll-state` und `focus` (nur fokussieren und melden —
das Löschen des Ungelesen-Abzeichens nicht), und `machine-state.ts`, der
Maschinenzustand (Cursor, Maße, Fokus, Selektion, Scroll, Progress).

Die Schnittstelle des Terminals ist die öffentliche xterm-API. Nur
`core/terminal/` importiert `@xterm/*`; nach oben gibt die Maschine eigene
Typen heraus (`machine-terminal.ts`: `MachineTerminal`, Buffer, Marker,
Decoration, Link-Provider, Parser-Hooks, Theme) — Member für Member der
Ausschnitt dieser API, den Cogno benutzt. xterms `Terminal` erfüllt sie, wie es
ist, und jede andere Implementierung der xterm-API ebenso; eine eigene
Abstraktion darüber gibt es nicht. Ein Member kommt mit seinem ersten Nutzer
dazu, nicht vorher.

Was Cogno im Code von xterm nimmt und nicht in dessen öffentlicher API steht,
liegt in `xterm-internals.ts` und nur dort: die Zellgröße und die Höhe des leeren
Alternate-Buffers. Eine andere
xterm-Version oder eine andere Implementierung der API ist gegen diese Datei
zu prüfen; `xterm-internals.spec.ts` schlägt fehl, wenn eines davon wegfällt.
Nicht erfasst sind xterms CSS-Klassen (`.xterm`, `.xterm-screen`,
`.xterm-helper-textarea`), die Selektoren und Styles in `core/terminal/` und
`core/workbench/` benutzen.

`input.handler` gehört **nicht** hierher: er schreibt Text in das Terminal,
als wäre er getippt, und leert es — Sitzungsarbeit. Vom Theme kennt die
Maschine nur, was `setOptions`
anwendet; die Werte liefert der Session-Host.

`input-writer.ts` gehört ebenfalls nicht hierher, obwohl sein Name danach klingt:
die Maschine schreibt Bytes (`pty.write`), er entscheidet *welche* — um aus
„git sta" ein „git status" zu machen, muss er wissen, was in der Eingabezeile
steht, wo der Cursor ist und ob die Shell „Zeile ersetzen" im
`COGNO:CAPS`-Handshake gemeldet hat. Alle drei sind Sitzungswissen; er liegt
mit den Editor-Aktionen in `core/session/editor/`.

**Session** ist die Bedeutung einer laufenden Sitzung: der Session-Host, der
eine Maschine besitzt und konfiguriert, das Sitzungsmodell (siehe unten), die
Interpretation der Sequenzen und alle sitzungsgebundenen Konsumenten —
Prompt-Dekoration, Editor-Aktionen, History, Recorder, Autocomplete, Composer,
Such-Engine, Links, Menüs, Snapshots. Alles darin lebt und stirbt mit der
Sitzung. Prüfkriterium: der Code braucht genau eine `sessionId` und wäre ohne
diese Sitzung sinnlos. Aufbau von `core/session/`: `host/` (der Session-Host,
`session-host.ts`), `model/` (das Sitzungsmodell mit Kommandos, cwd,
Capabilities, Eingabezeile und Shell-Kontext), `editor/` (u. a.
`input-writer.ts`), die Handler in `handlers/` (`input`, `terminal-padding`,
`terminal-title`, `terminal-notification`, `full-screen-app`¹, `link`,
`resume-link`, `clipboard`, `terminal-search`), die sitzungsgebundenen
Konsumenten (`autocomplete/`, `composer/`, `decoration/`, `history/`,
`recorder/`, `dropdown/`, `exec/`) und die Shell-Integration als `shells/`
(Shell-Definitionen, Support, Pfadadapter, Line-Editor-Wissen,
Integrationsskripte, CAPS-Handshake, `COGNO_*`-Env) — sie stellt den Kontext
einer Sitzung her und ist Core (Entscheidung 2): ohne sie gibt es keinen
Sitzungskontext, auf dem die übrigen Konsumenten aufbauen. Sie hat weder
`mode` noch eigene UI oder Settings und ist deshalb kein Feature;
das Feature-Manifest hat keinen Contribution-Punkt `shells?`, und es gibt
keinen Shell-Typ ohne Definition.
¹ Alt-Screen-*Erkennung* ist Maschine (Buffer-Typ), die *Reaktion* ist Session.

Drei Entscheidungen an dieser Grenze:

1. Terminal-Zustand ist geteilt in Maschinenzustand
   (`core/terminal/machine-state.ts`) und Sitzungsmodell
   (`core/session/model/session-model.ts`).
2. Die Maschine importiert keine Config. Sie bekommt Optionen als Werte, und
   der Session-Host liest sie aus der Config und schiebt sie bei Hot-Reload
   nach. Dasselbe in Gegenrichtung: die Maschine loggt und meldet nicht
   selbst, sondern veröffentlicht Fehler und Diagnosen als Ereignisse; der
   Host reicht sie an den Reporter weiter.
3. Fokus meldet die Maschine, die Workbench entscheidet. `focus.handler`
   meldet DOM-Fokus an den Session-Host, der ihn als Fakt veröffentlicht, und
   die Workbench setzt daraus den aktiven Pane.

**Das Sitzungsmodell ist veränderlich.** Eine Sitzung startet mit einem
Shell-Kontext (OS × Shell × WSL-Distro), aber der Kontext kann sich während der
Laufzeit ändern: `ssh` in einen Linux-Host, `wsl` aus der PowerShell, `bash`
aus `cmd`, `su`, ein Container. Ab da gelten Pfadinterpretation, Shell-
Definition, Capabilities, verfügbare Editor-Aktionen und die Zuordnung im
Recorder (Kontext-Spalte der History) nicht mehr. Ein einmal beim Start aus
dem Profil abgeleiteter Kontext reicht deshalb nicht.

Das Sitzungsmodell führt eine **Kontext-Zeitachse**. Ein Kontext hat
`{ shellType, backendOs, wslDistro?, host?, capabilities, since }`; der
aktuelle ist der letzte Eintrag. Kontextwechsel erkennt die Session aus
denselben Quellen wie alles andere: der neue `COGNO:CAPS`-Handshake, wenn die
innere Shell die Integration geladen hat (der erwünschte Fall), sonst
Heuristiken (Prompt-Ende ohne Cogno-Marker, `ssh`/`wsl` als laufendes
Kommando ohne Rückkehr). Ohne Handshake fällt die Session in einen
**unbekannten Kontext**: Pfadübersetzung, Editor-Aktionen und Recorder werden
sichtbar degradiert (Robustheit 4.3), nicht geraten (4.4). Kommt die äußere
Shell zurück (Exit des `ssh`-Kommandos, Prompt-Marker der äußeren Shell),
endet der Eintrag und der vorherige Kontext gilt wieder. Alle
sitzungsgebundenen Konsumenten lesen den Kontext aus dem Modell statt ihn
beim Start zu kopieren.

**Der Handshake ist authentisiert.** Jeder Prozess in der PTY kann
OSC-Sequenzen ausgeben — ein `cat` einer präparierten Datei, ein Build-Log,
die Ausgabe eines SSH-Hosts. Sobald `COGNO:CAPS` und `COGNO:PROMPT`
Pfadauflösung, Editor-Aktionen und `run` steuern, muss die Session wissen,
dass die Sequenz von *ihrer* Integration stammt. Dafür erzeugt Rust beim
Spawn ein zufälliges Sitzungsgeheimnis `COGNO_SESSION_TOKEN` in der
Umgebung (neben `COGNO_TERMINAL_ID` und `COGNO_HOST`); die Integrationsskripte
senden es in jeder modelländernden Sequenz mit (`COGNO:CAPS;token=…`,
`COGNO:PROMPT;token=…`). Die Session verwirft Sequenzen ohne passendes
Token, zählt sie und meldet ab einer Schwelle sichtbar „nicht
vertrauenswürdige Cogno-Sequenzen ignoriert" (4.3).

Was das abdeckt und was nicht: Es schützt gegen **Inhalte** — alles, was
durch die PTY läuft, ohne die Umgebung der Shell zu kennen. Es schützt nicht
gegen einen Prozess, der in derselben Shell mit derselben Umgebung läuft;
der kann das Token lesen, kann aber ohnehin alles, was der Nutzer kann. Für
SSH heißt das: der Host kennt das Token nicht, seine Ausgabe kann den
Kontext nicht umstellen — die Session bleibt im *unbekannten Kontext*,
außer der Nutzer leitet das Token bewusst weiter (`SendEnv
COGNO_SESSION_TOKEN` plus Integration auf dem Host). Dann ist der Wechsel
authentisiert und gewollt. Für WSL wird die Umgebung übernommen, der
Wechsel funktioniert ohne Zutun. Rein informative Sequenzen (OSC 0/2 Titel,
OSC 9 und OSC 777 Nachricht, 9;4 Fortschritt, OSC 8 Hyperlink) bleiben ohne
Token — sie ändern kein Modell, nur Anzeige. Dieselbe Herkunftsfrage stellt
sich bei OSC 52: die Zwischenablage zu lesen kann jeder Inhalt verlangen,
deshalb fragt die Session standardmäßig nach (`clipboard.read = ask`) — sie
meldet den Fakt `clipboardReadRequested`, die Workbench fragt den Nutzer und
ruft `answerClipboardRead` auf dem Host. Einfügen durch den Nutzer ist davon
nicht berührt.

**Was Prozesse Cogno sagen, geht über den Host ihres Rechners.** Einen
HTTP-Server hat die App nicht. Drei Dinge kommen von Prozessen, die nicht die
App sind: `cogno action run`, in einem
Terminal getippt, `cogno mcp`, das ein Coding-Agent startet (unten), und was
git und ssh fragen (unten). Alle drei sprechen mit dem Host ihres Rechners (2.7.1, „Weitergabe"), über dieselbe
Endpoint-Datei `host.json` und dasselbe Token wie die App; welche Datei, sagt
`COGNO_HOST`, das der Host jeder Shell mitgibt. Der Host reicht weiter,
was er nicht selbst beantwortet: an den Cogno, der das Terminal zeigt - auf
diesem Rechner oder einem anderen -, an den Cogno, dem die Sitzung des
Terminals gehört, oder an die App, die die Prompts einer Sitzung angemeldet
hat.

Geschützt ist das wie die App selbst: Die Datei darf nur ihr Eigentümer
lesen, der Host hört nur auf Loopback und spricht kein HTTP, eine Webseite
kann ihn also auch per DNS-Rebinding nicht erreichen. Den einzigen Port nach
außen öffnet die App für gekoppelte Rechner (2.7.3), und dort spricht sie nur
mit Rechnern ihrer Liste. Wer die Datei lesen
kann, kann ohnehin alles, was der Nutzer kann. `cogno action run`
geht nur an den Cogno, der das Terminal zeigt, in dem es getippt wurde; der
beantwortet es aus den Aktionen, die gerade laufen (`set_runnable_actions`).
Eine Shell erbt kein `COGNO_*` aus der Umgebung, mit der Cogno gestartet
wurde: Diese Variablen setzt nur der Host selbst.

**`cogno mcp`** ist ein MCP-Server auf stdin/stdout (`src-tauri/src/mcp.rs`),
für einen Coding-Agent. Jeder Tool-Aufruf ist eine Frage wie
`cogno action run`. Aktionen (`RunAction`, `ListActions`) beantwortet die App
selbst aus `set_runnable_actions`; was nur das Fenster weiß - was dort offen
ist, die Settings -, reicht sie als `AskWindow` an ein Fenster weiter
(`agent_questions.rs`): Werkzeug und Argumente, wie der Agent sie gab, und
`AgentQuestionsService` (`core/workbench/external/`) antwortet. Offene
Fragen an ein Fenster, auf die nur dieses antworten darf, halten
`agent_questions.rs` und `run_questions.rs` gleich (`window_asks.rs`). Eine
Einstellung ändert er über `ConfigService.update`, den einen Weg in die
Datei (5).

**Das Terminal des Agenten muss `cogno mcp` nicht kennen.** Steht
`COGNO_TERMINAL_ID` in seiner Umgebung, geht die Frage an den Cogno, der das
Terminal zeigt, und wirkt in dessen Fenster, mit derselben Grenze wie
`cogno action run`: Zeigt es ein anderer Rechner, lehnt dieser ab. Fehlt sie,
geht die Frage an den Cogno dieses Rechners (`ThisMachine`, 2.7.1) und wirkt
in dem Fenster, das zuletzt benutzt wurde; `get_state` markiert dann kein
eigenes Pane. Geraten wird das Terminal nicht, auch nicht aus den Prozessen
darüber: Codex startet die MCP-Server aller Sitzungen aus einem Dienst, mit
wenigen Variablen, und der Dienst trägt die ID des Terminals, aus dem er
einmal gestartet wurde. Fehlt auch `COGNO_HOST`, ist es der Cogno, dessen
Binary beim Agenten eingetragen ist, auch wenn der Agent im Terminal eines
anderen Builds läuft. Damit bedient auch ein Agent außerhalb von Cogno den
Cogno dieses Rechners, wenn der Nutzer ihn dort eingetragen hat; wer als
dieser Nutzer läuft, kann die Config ohnehin ändern.

**Prozesse ohne Terminal fragen über denselben Weg.** Was `run` startet
(2.2), hat keine PTY; git und ssh würden Zugangsdaten, Passphrasen und
Host-Keys dort abfragen und ohne Terminal abbrechen. Sie fragen deshalb
über einen Helfer, und der Helfer ist das Cogno-Binary selbst unter anderem
Aufruf: er fragt über den Host seines Rechners und druckt die Antwort. Zwei
Helfer gibt es. **Askpass** für das, was `ssh` fragt: der Runner setzt
`GIT_TERMINAL_PROMPT=0` und zeigt `GIT_ASKPASS`/`SSH_ASKPASS` auf das
Binary, das mit dem Prompt-Text und dem Token des Laufs fragt
(`commands/askpass.rs`, `Question::Prompt`). Solange der Lauf dauert, hat
die App die Prompts seiner Sitzung beim Host angemeldet (`OwnPrompts`, mit
Antwort, bevor der Lauf startet; der Wächter `OwnedPrompts` meldet sie auf
derselben Verbindung wieder ab); der Host gibt sie ihr und keinem anderen
Cogno. Das tut jeder Lauf, auch einer, der keine Prompts beantwortet: git
fragt nach einer Anmeldung auch dort. Und gits **Credential-Helper** für
Zugangsdaten über HTTPS (`Question::Credential`, nächster Absatz).

Beide münden in denselben Kanal zum Fenster
(`commands/run_questions.rs`): eine **Frage einer Art** mit Nutzlast an das
Fenster des Laufs, und dessen Antwort. Der Kanal kennt keine Art; drei gibt
es: `prompt` (der Text, den ssh gedruckt hätte), `credential` (git braucht
Zugangsdaten für einen Origin) und `credential_rejected` (git meldet seine
Zugangsdaten für einen Origin als abgelehnt). Die Sitzungs-ID vergibt der
Aufrufer je Lauf (`CommandRunnerHostService`) und steht als
`COGNO_RUN_SESSION` in der Umgebung des Laufs; jede Frage trägt sie, und
so landet sie beim **Lauf, der sie ausgelöst hat**. `run` nimmt dafür
`answers` (`ProcessAnswers` in `core/api`): wer Prompts beantwortet, wer
Zugangsdaten, wer von einer Ablehnung erfährt. Jeder Teil ist optional, und
der Lauf nennt dem Backend beim Start die Arten, die er beantwortet — eine
Frage, für die niemand da ist, erreicht kein Fenster. Das Feature, das git
gestartet hat, antwortet mit seinem eigenen Dialog und seinem eigenen
Wissen (das Git-Feature liest aus dem Prompt-Text, ob eine Ja/Nein-Frage
oder eine verdeckte Eingabe gemeint ist). Core kennt den Inhalt keiner
Frage: für einen Lauf über die gebundene Sitzung, der keine Prompts
beantwortet, zeigt die Workbench nur den Text und ein maskiertes Feld
(`core/workbench/external/process-prompt.service.ts`); ein Lauf, der nicht
über die gebundene Sitzung kam (Autocomplete), beantwortet nichts. Die
Antwort geht per `run_question_answer` zurück. Ablehnen heißt „keine
Antwort": bei einem Prompt meldet git einen fehlgeschlagenen Lesevorgang;
endet der Prozess vorher, feuert das `closed`-Signal der Frage und der
Dialog geht zu. Solange eine Frage offen ist, läuft der Timeout des Befehls
nicht.

Das Token der Helfer ist eines je Lauf (`COGNO_RUN_TOKEN`), und die App
beantwortet einem Helfer nur Fragen mit dem Token seines Laufs: Helper,
die git startet, erben die Umgebung des Laufs und können damit
höchstens das Fenster dieses Laufs fragen. Für eine WSL-Distro übersetzt
`WSLENV` die Pfade.

**Anmeldungen: Cogno ist gits Credential-Helper.** GitHub, GitLab und
Codeberg nehmen über HTTPS kein Kontopasswort an, nur ein Token. Statt es
tippen zu lassen, meldet Cogno im Browser an (OAuth, Authorization Code mit
PKCE) und gibt git das Token. Das zerfällt in drei Teile mit je einem
Besitzer:

- **Das Backend besitzt die Anmeldungen** (`src-tauri/src/sign_ins/`). Es
  öffnet den Browser, nimmt den Rücksprung auf einem eigenen Listener an
  `127.0.0.1` mit zufälligem Port entgegen (einer je Anmeldung, mit Timeout
  und abbrechbar; es ist der einzige Ort, an dem die App HTTP annimmt),
  tauscht den Code und erneuert Tokens. Es gibt
  genau diesen einen Ort, weil Refresh-Tokens Einmal-Tokens sind: zwei
  Fenster, die gleichzeitig erneuern, verlören die Anmeldung. Je Origin
  (`https://host[:port]`) läuft alles hintereinander, und das neue Paar ist
  gespeichert, bevor git seine Antwort bekommt. Die Anmeldung läuft immer
  auf dem Rechner des Nutzers, auch wenn git in einer WSL-Distro läuft.
- **Tokens liegen im Schlüsselbund des Systems** (`src-tauri/src/keychain.rs`,
  der eine Zugang dazu für das ganze Backend; macOS Keychain, Windows
  Credential Manager, Secret Service unter Linux), Access- und Refresh-Token
  als getrennte Einträge (Windows fasst 2560 Bytes je Eintrag), unter einem
  Dienstnamen je Build, damit eine Dev-Instanz die Anmeldungen der
  Release-Instanz nicht anfasst. Nie in der Config, im localStorage, in
  einem Log oder in der Webview: das Fenster erfährt, **dass** ein Origin
  angemeldet ist, nie das Token. Was kein Geheimnis ist (Endpunkte,
  Client-ID, Scopes, Ablaufzeit), steht in `~/.cogno/sign-ins.json`; ein
  Eintrag dort ohne seinen Schlüsselbund-Eintrag gilt als abgemeldet und
  wird beim Lesen entfernt. Nimmt der Schlüsselbund die Anmeldung nicht
  (Linux ohne Secret Service), hält das Backend die Tokens nur bis zum
  Beenden, schreibt sie nicht in den Index und sagt das im Dialog.
- **Das Git-Feature besitzt das Wissen über die Anbieter**
  (`features/git/hosts/`): Endpunkte, Client-ID, Scopes und der Name, den
  git als Benutzer nennt. Es reicht sie beim Anmelden an
  `platform/sign-ins.ts`; Backend und Core kennen keinen Anbieter. Die
  Client-ID steht im Quelltext, bei GitHub auch das Client-Secret: GitHub
  verlangt es selbst mit PKCE, und in einer Desktop-App ist es kein
  Geheimnis (RFC 6749 §2.1). Browser-Anmeldung gibt es für github.com,
  gitlab.com und codeberg.org; Azure DevOps, Bitbucket und selbst betriebene
  Instanzen bleiben beim Token, weil sie eine je Instanz registrierte App
  oder einen vertraulichen Client verlangen.
- **Ein Origin hat genau eine Schreibweise, und nur das Backend bildet
  sie** (`git_config.rs`: Schema und Host klein, der Standardport des
  Schemas weggelassen). Unter ihr stehen Index, Config-Datei und die Liste
  für die Fenster, und so fragt git. Das Feature leitet den Origin eines
  Remotes deshalb nicht selbst ab, sondern fragt das Backend
  (`sign_ins_origin_of`); ein Remote über ssh hat keinen.
- **Im Browser angemeldet wird nur über `https`.** Das Token geht mit jeder
  Anfrage an den Origin, über `http` läse es jeder auf dem Weg. Das Feature
  bietet die Anmeldung dort nicht an (`browserSignIn`), das Backend lehnt
  sie ab; getippte Zugangsdaten gehen weiter.
- **Auch die Adressen des Anbieters müssen `https` sein** (`authorize_url`,
  `token_url`): dorthin gehen Code und Refresh-Token. Das Backend prüft es
  beim Anmelden und beim Lesen des Index; ein Eintrag, den es selbst nicht
  geschrieben hätte (anderes Schema, andere Schreibweise des Origins), gilt
  nicht als Anmeldung.
- **Abbrechen gilt bis unmittelbar vor dem Speichern**, auch während der
  Code getauscht wird: entweder kam der Abbruch davor, oder die Anmeldung
  steht. Kein Ausgang lässt eine wartende Anmeldung zurück.

Git erreicht das über eine Datei, die allein das Backend schreibt:
`~/.cogno/git-credentials.gitconfig`. Sie trägt das Cogno-Binary als
Credential-Helper für alle Hosts ein (git hängt ihn hinter die Helper des
Nutzers) und setzt ihn für jeden angemeldeten Origin als **einzigen**
Helper. Der Runner und jede Shell bekommen sie über
`GIT_CONFIG_COUNT`/`include.path` mit; die Config des Nutzers wird nie
angefasst. Daraus folgen die Regeln:

1. **Ein im Browser angemeldeter Origin wird nur von Cogno bedient.** Kein anderer
   Helper bekommt `get`, `store` oder `erase` dafür, also liegt nirgends
   eine Kopie des Tokens, die ihre Ablaufzeit verliert und später einen
   Push scheitern lässt.
2. **Jeder andere Origin läuft über die Helper des Nutzers** (`gh`, `glab`,
   Keychain, Credential Manager), Cogno zuletzt — auch einer, dessen
   getippte Anmeldung Cogno sich merkt: Die Helper des Nutzers können dort
   Anmeldungen anderer Benutzer haben, und eine abgelehnte meldet git allen.
3. **Der Helper ist das Binary selbst** (`cogno git-credential
   get|store|erase`), wie bei Askpass, und fragt über den Host seines
   Rechners (`Question::Credential`) den Cogno, der gestartet hat, worin
   git läuft: aus einem Lauf des Runners die App, die dessen Prompts
   angemeldet hat (`PromptSession`, mit dem Lauf-Token), aus einem Terminal
   den Cogno, dem dessen Sitzung gehört (`TerminalOwner`). Das ist immer
   der Cogno des Rechners, auf dem git läuft, auch wenn ein gekoppelter
   Rechner das Terminal zeigt: Es gelten die Anmeldungen dieses Rechners,
   und die App gibt ihr Token keinem anderen Rechner. Ebenso im Lauf, den
   ein gekoppelter Rechner hier startet (2.7.1, „Läufe und Dateien"): Die
   App dieses Rechners antwortet aus ihren Anmeldungen und fragt kein
   Fenster. Was in der Shell läuft,
   bekommt es aber, und wer sie zeigt, sieht, was sie ausgibt (unten). Ist der Origin angemeldet, antwortet das
   Backend selbst, ohne Fenster. Sonst entscheidet, wer fragt. Aus einem
   Lauf des Runners geht die Anfrage an den **Lauf, der sie ausgelöst
   hat**: als Frage der Art `credential` (oben). Das
   Git-Feature zeigt seinen Dialog: im Browser anmelden, dann antwortet das
   Backend mit dem neuen Token, oder Name und Token tippen, dann reicht das
   Feature beides durch. Lehnt der Nutzer ab, sagt der Helper git `quit`,
   und git fragt nicht weiter. Ein Lauf, der keine Zugangsdaten beantwortet,
   bekommt vom Helper nichts: kein Fenster wird gefragt, und git geht weiter
   zu seinem eigenen Prompt, der über Askpass als `prompt` ankommt.
   Ein `git push`, das der Nutzer im Terminal tippt, bekommt
   nur für angemeldete Origins eine Antwort: sonst fragt git im Terminal,
   wo es hingehört.
4. **Getipptes gilt, sobald git meldet, dass es funktioniert hat** (`store`).
   Bis dahin bekommt es nur der Lauf, in dem es getippt wurde: Einen Token
   ohne die nötigen Rechte lehnt der Server ab, ohne dass git ihn als
   abgelehnt meldet, und der nächste Lauf muss neu fragen können. Danach
   bleibt es eine Stunde im Speicher, nur für die Läufe, oder auf Wunsch
   („Remember me" im Dialog) dauerhaft: als Anmeldung, das Passwort im
   Schlüsselbund, der Name im Index, auch für git im Terminal und nur über
   `https`. Gemerkt wird es für das, wonach git gefragt hat: nennt die
   Adresse des Remotes einen Benutzer, für diesen (`https://name@host`),
   auch wenn ein anderer Name getippt wurde, sonst für den Origin. So stehen
   mehrere Benutzer eines Origins nebeneinander. Die Helper des Nutzers ruft
   git nach einem erfolgreichen Zugriff ebenfalls zum Speichern, mit oder
   ohne „Remember me"; der Dialog sagt das.
5. **Ein abgelehntes Token meldet git mit `erase`.** Das Backend erneuert
   einmal; gelingt das nicht, ist der Origin abgemeldet, die Datei neu
   geschrieben und die Fenster benachrichtigt (`sign-ins-changed`). Kommt
   bei der Erneuerung keine Antwort (offline, Schlüsselbund), bleibt die
   Anmeldung, und git bekommt das bisherige Token, solange es noch gilt.
   Dasselbe gilt für eine Anmeldung ohne Refresh-Token: ihr Token wird
   ausgegeben, bis es abläuft, erst dann ist der Origin abgemeldet.
   `erase`
   ist zugleich das Signal, dass ein Lauf an den Zugangsdaten gescheitert
   ist: der Lauf erfährt den Origin als Frage der Art `credential_rejected`,
   bevor git endet, und das Feature startet ihn neu, ohne gits Text zu
   lesen: git fragt dann nach einer anderen Anmeldung. Das bleibt in dem
   Repository, in dem der Lauf begann. Gibt ein Helper des Nutzers immer
   wieder eine abgelehnte heraus, öffnet es den Zugangsdialog. Das Ergebnis eines Laufs
   trägt deshalb nichts über git.

Angemeldet wird, wenn git fragt (der Zugangsdialog), oder vorab in den
Settings: Das git-Feature zeigt dort als `settingsBlocks` (5) je Host, auf
dem Cogno im Browser anmeldet (`browserSignInHosts`), ob es angemeldet ist,
und An- und Abmelden; dazu zum Abmelden jeden anderen Server, dessen
getippte Anmeldung Cogno sich merkt.

Die Variablen für gits Config-Datei bekommt jeder Prozess, den Cogno
startet, nicht nur git: eine Anmeldung gilt für die Umgebung, wie
`COGNO_HOST`, und git wird auch von dem gestartet, was Cogno startet (ein
Skript, `npm`, `gh`). Einem Programm, das kein git ist, sagen sie nichts.
Einer Shell gibt die App sie beim Start mit der Umgebung ihres Profils mit
(`pty_spawn`); der Host weiß nichts von git.

Wer in einer Cogno-Shell läuft, kann sich über den Helper das Token eines
angemeldeten Origins geben lassen - auch in einer Shell, die ein gekoppelter
Rechner zeigt oder hier gestartet hat: Wer sie bedient, kann es mit `git
credential fill` lesen. Mit dem Koppeln bekommt der andere Rechner eine Shell
dieses Nutzers, und mit ihr alles, was dieser Nutzer hier darf. Das ist dieselbe Grenze wie bei der
Endpoint-Datei des Hosts (oben) und wie bei jedem Keychain-Helper, den `git
credential fill` befragt. `include.path` aus der Umgebung braucht git 2.31; ein älteres
git sieht die Datei nicht und fragt über Askpass, Name und Passwort als
zwei Prompts, bei jedem Lauf neu: dort merkt sich niemand etwas. Eine Shell in einer WSL-Distro
bekommt die Datei noch nicht mit (der Runner dort schon, über `WSLENV`).

Jeder Kontexteintrag der Zeitachse hat eine **Revision**; `run` und jede
schreibende API-Operation nennen die Revision, mit der sie geplant wurden,
und werden abgelehnt, wenn sie nicht mehr aktuell ist.

**Workbench** ist die Schicht, die Sitzungen anordnet, benennt, fokussiert,
öffnet und schließt, und die alles Übergreifende bedient, das der Nutzer
außerhalb einer Sitzung sieht: Tabs, Panes, Workspaces, Seitenleiste, Fenster,
Benachrichtigungen, Aktionen, Keybindings, externe Steuerung und den
Feature-Host. Sie kennt Sessions nur als einhängbare Hosts mit Identität —
niemals deren Inhalt. Prüfkriterium: braucht der Code die *Menge* der
Sitzungen oder die Layout-Identität `{windowId, workspaceId, tabId, sessionId}`, nicht
eine einzelne Sitzung samt Bytestrom, Eingabezeile oder cwd? Der Fokus
(„welches Pane ist aktiv") ist Workbench-Zustand. Ein angepinntes Side-Panel
steht als weiteres Pane neben den Terminals, ein schwebendes liegt wie ein
Dialog darüber. Die Reihenfolge der angepinnten zieht der Nutzer am Kopf eines
Panels; sie gilt wie Pin und Breite für das Fenster, nicht für einen Tab, und
die Rail behält ihre eigene. Welches Terminal aktiv ist, hält `grid-list/`;
ob stattdessen ein Panel die Tastatur hat, hält `side-menu/`
(`SideMenuService`). Dort liegt auch, wie ein Panel sie wieder abgibt —
Escape, ein Druck daneben, sein Eintrag in der Rail und seine Aktion, für jedes Panel gleich, ob Feature oder
nicht: die Tastatur geht ans Terminal zurück, angepinnt wie schwebend; das
angepinnte bleibt dabei stehen, das schwebende schließt. Ein Panel, das auf
Expandieren gestellt ist, spannt nur über die ganze Fläche, solange es die
Tastatur hat — so ist nie ein Terminal verdeckt, das sie hat, und höchstens
ein Panel expandiert. Ein angepinntes ist danach nicht mehr auf Expandieren
gestellt, ein schwebendes geht beim nächsten Mal wieder expandiert auf. Ein
Feature kann eine eigene Komponente neben seinem Panel über den Terminals
zeigen (`showBeside()` am Handle), etwa einen Diff: das Panel nimmt dafür die
Tastatur und bleibt stehen, wie es ist, und was neben ihm liegt, gehört zu ihm
und geht mit der Tastatur.
Zeigt ein Panel selbst ein Terminal und arbeitet mit ihm
weiter (`showTerminal`, `openTabAt`), behält es die Tastatur
(`keepKeyboardInPanel`): das gezeigte Terminal nimmt sie nicht, wird aber das
aktive Pane, an das sie später zurückgeht. Ein Pane ohne Tastatur sieht überall gleich aus,
Terminal wie Panel. Tasten bindet ein Panel nur über diesen Weg
(`registerKeybindListener`, solange es die Tastatur hat), nie mit einem
eigenen Listener auf der Seite: so entscheidet eine Stelle, wem eine Taste
gehört (`keybindings/keybind.service.ts`). Eine gebundene Taste gehört dem
Panel, auch in einem Textfeld; welche Drücke es nicht nimmt, sagt es selbst
(`takes`), und die gehen weiter, als wäre nichts gebunden - die Pfeiltasten
des Git-Panels etwa bleiben in einem Feld dem Feld. Was über der Workbench
liegt, hat die Tasten vor allem darunter: solange ein Dialog oder ein
Kontextmenü offen ist (`DialogService.hasOpen`, `ContextMenuOverlayService.isOpen`),
bekommt kein Panel eine Taste, und von den Keybindings feuern nur die mit
`always`. Ein Dialog hält dazu den Fokus (`shared/ui/dialog/keyboard-hold.ts`),
damit Getipptes in ihm landet und nicht im Terminal dahinter. Ordner in `core/workbench/`
u. a.: `tab-list/`, `grid-list/`, `terminal/` (Einhängen der Session-Hosts,
`TerminalSessionRegistry`), `workspace/`, `side-menu/` (Rail, Panel,
`ui-state`), `window/`, `app-buttons/`, `header/`, `app-menu/`,
`native-menu/`, `notification/`, `actions/`, `keybindings/`, `external/`
(CLI), `bus/`, `feature-host/` und `api-adapters/`.

`command-log/` hängt in `core/` nur von `infrastructure/` ab (DB-Bridge);
`session/` und `workbench/` dürfen es importieren.

**Zwischen Session und Workbench gibt es genau eine Richtung: `workbench →
session`.** Die Workbench hält die Session-Hosts
(`TerminalSessionRegistry`), hängt sie ein und aus, und liest ihr Modell. Die
Session importiert nichts aus der Workbench und weiß nicht, ob sie in einem
Tab, einem Pane oder gar nicht angezeigt wird.

Informationen fließen trotzdem nach oben — als **Fakten über das Modell**, nie
als Befehle an die Workbench. Die Session veröffentlicht auf ihrem Modell bzw.
ihrem Lebenszyklus: cwd geändert, Titel geändert oder gelöscht (OSC 0/2), Kommando
begonnen/beendet mit Dauer und Exit-Code, Shell-Kontext gewechselt,
OSC-9-/OSC-777-Nachricht empfangen, Fortschritt (OSC 9;4), Prozess beendet. Die
Workbench abonniert das und entscheidet selbst: Tab-Titel und Busy-Indikator
aktualisieren, bei Prozessende Pane und — wenn es das letzte Pane war — Tab
entfernen. Was ein Fakt meldet, das das Modell hält (cwd, Titel), liest jeder
aus dem Modell; niemand führt eine eigene Kopie davon. Den Titel, den das
laufende Programm gesetzt hat, hält allein das Modell: der Tab-Titel der
Workbench und, über den `TerminalMonitorPort`, die Features leiten das Ihre
daraus ab. Auch Benachrichtigungen entstehen so: die Session meldet „Kommando
endete nach 90 s" oder „OSC 9 kam", der Notification-Dispatch der Workbench
entscheidet Schwelle und Kanäle (für lange Kommandos
`completed-command-notification.handler` in `core/workbench/terminal/`).
Das Ungelesen-Abzeichen ist ein Kanal (`badge`) wie Toast und OS-Meldung; er
setzt es über die Session-Registry auf dem Modell der Session, zu der die
Meldung gehört. Es liegt im Sitzungsmodell, weil die Session es selbst
löscht — bei Eingabe und bei Fokus — und es mit ihr stirbt. Welches Pane
maximiert ist, ist dagegen reiner Workbench-Zustand und liegt im
`GridListService`. Es spannt wie ein expandiertes Side-Panel bis an die Rail,
auch über die angepinnten Panels, und geht in seine Größe zurück, sobald eines
von ihnen die Tastatur bekommt.
PTY-Exit meldet die Session als Fakt `exited` (siehe 2.3), nicht als Befehl
`RemovePane` an das Layout. Die Session kennt keinen Bus: sie veröffentlicht
ihre Fakten auf `facts$` (`SessionHost`, `SessionModel`), ausschließlich als
Ereignisse in Vergangenheitsform; Aktionsnamen der Workbench (`RemovePane`,
`CloseTab`, `FocusPane` …) kommen darin nicht vor — prüfbar per Typregel.
Die Workbench liest sie über die Session-Registry.

Der App-Bus der Workbench (`core/workbench/bus/`) ist **ein Strom, abonniert
nach Nachrichtentyp**
(`on$(type)`, `once$(type)`, `publish`): jeder Abonnent eines Typs bekommt
eine Nachricht genau einmal, synchron, in Abo-Reihenfolge. Pfade und
Capture-/Target-/Bubble-Phasen gibt es nicht — niemand hat sie genutzt, und
sie ließen einen Abonnenten oberhalb des Zielpfads dieselbe Nachricht zweimal
bekommen. Der Bus verbindet Teile, die **weit voneinander entfernt** liegen:
Sender und Empfänger kennen sich nicht und importieren sich nicht
(`ActionFired`, `FocusTerminal`, `TerminalRemoved`, `Notification`). Das
verhindert, dass jeder jeden importiert. Liegen zwei Teile nah beieinander —
im selben Bereich, einer besitzt den anderen —, ruft der eine den anderen
direkt auf; der Bus wäre dort ein Umweg.

Die Grenze bleibt damit per Pfadregel prüfbar: `session/` importiert
`workbench/` nicht.

Warum die Richtung so herum: **der Besitzer kennt das Besessene, nie
umgekehrt.** Die Workbench erzeugt Sessions (Tab öffnen, Split), hängt sie
ein und aus, schließt sie und liest ihr Modell für Titel, Busy und Badge —
das geht nicht ohne die Host-Schnittstelle. Die Session dagegen muss ohne
Workbench sinnvoll sein: im Test, beim Restore in einem unsichtbaren Tab, in
einem künftigen Headless-Betrieb über die CLI. Dieselbe Richtung gilt eine
Ebene tiefer: der Session-Host besitzt die Maschine und importiert sie, die
Maschine weiß nichts von der Session.

```
features/            Git, Coding-Agents, Palette, …
    │  benutzen Ports, erfüllen Contributions
    ▼
core/api/            nur Verträge: SessionApi, TerminalMonitor, TerminalNavigator,
    ▲                TerminalPlacement, ProgramStatus, Ports (Config, Actions, …), contributions/
    │  implementieren Ports, lesen Contributions
    ├────────  core/workbench/   Fokus, Layout-Identität, Reveal, Feature-Host, api-adapters/
    │                 │  besitzt
    │                 ▼
    ├────────  core/session/     Host, Modell, sitzungsgebundene Konsumenten
    │                 │  besitzt
    │                 ▼
    │           core/terminal/    die Maschine (kennt die API nicht)
    └────────  core/infrastructure/, core/command-log/
```

`core/api/` liegt damit **unter** den übrigen Core-Schichten, nicht über
ihnen: Verträge hängen von nichts ab, die Implementierungen hängen von den
Verträgen ab. Deshalb kann jede Core-Schicht einen Vertrag benutzen oder
implementieren, den auch Features brauchen — ohne dass er nach `shared/`
ausweichen muss. `bootstrap/` bindet jeden Port an seine Implementierung.

Die Importmatrix, mit Dependency Cruiser erzwungen (Zeile darf Spalte
importieren):

| von ↓ | `shared` | `platform` | `core/api` | `core/infrastructure` | `core/terminal` | `core/command-log` | `core/session` | `core/workbench` | `features` |
|---|---|---|---|---|---|---|---|---|---|
| `shared` | – | | | | | | | | |
| `platform` | ✔ | – | | | | | | | |
| `core/api` | ✔ | ✔ | – | | | | | | |
| `core/infrastructure` | ✔ | ✔ | ✔ | – | | | | | |
| `core/terminal` | ✔ | ✔ | | | – | | | | |
| `core/command-log` | ✔ | ✔ | ✔ | ✔ | | – | | | |
| `core/session` | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | – | | |
| `core/workbench` | ✔ | ✔ | ✔ | ✔ | | ✔ | ✔ | – | |
| `features` | ✔ | ✔ | ✔ | | | | | | nur sich selbst |
| `bootstrap` | alles | | | | | | | | |

**Die Matrix als Dependency-Cruiser-Regeln** (`.dependency-cruiser.cjs`,
`pnpm lint:architecture`). Sinngemäß, Pfade unter `src/`:

```js
// Fundament
{ name: "tauri-only-in-platform", from: { pathNot: "^platform/" },
  to: { path: "(^|/)@tauri-apps/" } },
{ name: "xterm-only-in-the-machine", from: { pathNot: "^core/terminal/" },
  to: { path: "(^|/)@xterm/" } },
{ name: "shared-imports-nothing", from: { path: "^shared/" },
  to: { path: "^(platform|core|features|bootstrap)/" } },
{ name: "shared-domain-framework-free",
  from: { path: "^shared/(domain|support)/" }, to: { path: "(^|/)(@angular/|rxjs(/|$))" } },
{ name: "shared-domain-knows-no-ui",
  from: { path: "^shared/(domain|support)/" }, to: { path: "^shared/ui/" } },
{ name: "platform-imports-only-shared", from: { path: "^platform/" },
  to: { path: "^(core|features|bootstrap)/" } },

// core, von unten nach oben
{ name: "api-is-contracts-only", from: { path: "^core/api/" },
  to: { path: "^core/(?!api/)|^features/|^bootstrap/" } },
{ name: "infrastructure-knows-no-product-layer",
  from: { path: "^core/infrastructure/" },
  to: { path: "^core/(terminal|command-log|session|workbench)/|^features/|^bootstrap/" } },
{ name: "terminal-is-the-machine", from: { path: "^core/terminal/" },
  to: { path: "^core/(?!terminal/)|^features/|^bootstrap/" } },
{ name: "command-log-uses-only-infrastructure",
  from: { path: "^core/command-log/" },
  to: { path: "^core/(terminal|session|workbench)/|^features/|^bootstrap/" } },
{ name: "session-knows-no-workbench", from: { path: "^core/session/" },
  to: { path: "^core/workbench/|^features/|^bootstrap/" } },
{ name: "workbench-knows-no-machine", from: { path: "^core/workbench/" },
  to: { path: "^core/terminal/|^features/|^bootstrap/" } },

// Features
{ name: "features-see-only-the-api", from: { path: "^features/" },
  to: { path: "^core/(?!api/)|^bootstrap/" } },
{ name: "no-feature-imports-another",
  from: { path: "^features/([^/]+)/" },
  to: { path: "^features/", pathNot: "^features/$1/" } },
{ name: "manifest-is-data", from: { path: "\\.manifest\\.ts$" },
  to: { path: "@angular/|\\.(feature|component|service|lifecycle|directive)\\.ts$" } },
{ name: "feature-list-names-manifests", from: { path: "^bootstrap/features\\.ts$" },
  to: { pathNot: "\\.manifest\\.ts$|^core/api/contributions/feature-code\\.ts$",
        dependencyTypesNot: ["dynamic-import"] } },
{ name: "core-names-no-feature", from: { path: "^(core|shared|platform)/" },
  to: { path: "\\.manifest\\.ts$" } },

// Bootstrap
{ name: "nothing-imports-bootstrap", from: { pathNot: "^bootstrap/" },
  to: { path: "^bootstrap/" } },
{ name: "known-aliases-only", from: { path: "^src/" },
  to: { dependencyTypes: ["unknown"],
        path: "^@cogno/(?!shared|platform|core|features|bootstrap)(/|$)" } },

// Überall
{ name: "no-circular", from: { path: "^src/" }, to: { circular: true } },
```

`no-circular` zählt auch reine Typ-Importe: Specs laufen mit
`emitDecoratorMetadata`, dort werden Konstruktor-Typen beim Laden einer
Klasse ausgewertet, und ein Kreis kann eine Injektion `undefined` machen.

Zwei Regeln lassen sich nicht als Import ausdrücken und bekommen einen
eigenen Test:

- **Fakten, keine Befehle:** Nachrichtentypen, die aus `core/session/`
  publiziert werden, sind in einer Union `SessionFact` deklariert; ein
  Typtest stellt sicher, dass `SessionFact` und `WorkbenchAction` disjunkt
  sind und `session/` nur `SessionFact` publiziert.
- **Ein Fenster kennt kein anderes:** kein Modul außer `platform/` ruft
  `emit_to`/Fenster-Labels — als `to: { path: "(^|/)@tauri-apps/api/event" }`
  ohnehin durch Regel 1 abgedeckt.

Daraus folgen die Regeln, die man sich merken muss:

- Nur `platform/` importiert Tauri, nur `core/terminal/` importiert xterm. `shared/` importiert nichts Internes und
  kennt keine Fremdtechnik; es enthält keine Verträge zwischen Core und
  Features.
- `core/api/` enthält nur Verträge und importiert nichts aus `core/`. Jede
  Core-Schicht außer `terminal/` darf sie benutzen und implementieren.
- `core/terminal/` importiert nichts anderes aus `core/` — auch nicht
  `infrastructure/` oder `api/` (Grenz-Entscheidung 2 unten).
- `core/session/` importiert `workbench/` nicht; `workbench/` darf
  `session/` importieren (Host-Schnittstelle, Modell). Nachrichten aus
  `session/` sind Fakten (Vergangenheitsform), nie Workbench-Aktionen.
- Adapter, die `session/` und `workbench/` zusammensetzen, liegen in
  `core/workbench/api-adapters/`. Ein Port, dessen Implementierung einer
  tieferen Schicht gehört, wird dort implementiert (`CommandRunner` in
  `session/`, `ApplicationConfigurationPort` in `infrastructure/`).
- `core/api/` ist der einzige Ort in `core/`, den Features importieren.
  Features kennen `shared/`, `platform/` und `core/api/` — sonst nichts
  (Entscheidung 10). Logging, Fehler-Reporter und Settings erreichen ein
  Feature über die API bzw. seine Contributions, nie per Import aus
  `infrastructure/`.
- Nur `bootstrap/` kennt alle konkreten Teile und verdrahtet ihre Ports.

### 2.2 Die zwei Achsen

**Achse 1 — Bezugsgröße: eine Sitzung oder die Menge?** Prüfbar: braucht es eine
`sessionId` oder die Liste?

| | sitzungsgebunden | übergreifend |
|---|---|---|
| `core` | Modell, Command-Recorder, History, Autocomplete, Composer, Prompt-Dekoration, Editor-Aktionen, Such-Engine | Tabs, Panes, Workspaces, Seitenleiste, Fenster, Notification-Dispatch, Kommandodaten (Schema + Abfrage-API) |
| Feature | Git, Prozess-Info, Such-Panel | Coding-Agents, Notification-Übersicht, Palette, Statistik (künftig) |

**Wessen Fakt ist es?** (Entscheidung 10) Die Frage ist nicht, *wer* einen
Fakt ermittelt, sondern *worüber* er ist:

- Ein Fakt **über die Sitzung** — cwd, Kommandos, Shell-Kontext, Busy,
  Prozessbaum („was läuft in meiner PTY") — ist Core: Sitzungsmodell, nach
  außen im Protokoll. Ebenso Fakten über die Workbench (Fokus, Layout).
- Ein Fakt **über etwas anderes, das man von der Sitzung aus beobachtet** —
  das Git-Repository im cwd, der Zustand eines Coding-Agents, die Antwort
  eines LLM — gehört dem Feature. Es ermittelt ihn selbst: kontextfreie
  Zugriffe (HTTP, Opener, Clipboard) direkt über `platform/`, alles im
  Sitzungskontext über die gebundene Session — `boundSession.run({
  executable, args, contextRevision })`, `boundSession.fs` — weil erst der
  *aktuelle* Shell-Kontext (2.1, Zeitachse) bestimmt, welcher Pfadadapter
  gilt. `run` nimmt **keine Shell-Zeichenkette**, sondern Programm und
  Argumentliste: kein Quoting, keine Injection über Pfade mit Leerzeichen
  oder Anführungszeichen, und die Argumente lassen sich vor dem Start
  kontextgerecht übersetzen. Optional bekommt der Prozess `stdin` — einen
  Patch für `git apply`, nie eine Shell-Eingabe — und `answers`
  für das, was er ohne Terminal fragen würde (2.1). `contextRevision` ist die Revision des
  Kontexteintrags, mit dem das Feature geplant hat; ist sie nicht mehr
  aktuell, lehnt `run` ab statt im falschen Kontext zu laufen. `run` startet einen
  **eigenen, unsichtbaren Prozess** im Kontext der Sitzung (cwd, Env; in
  einer WSL-Distro über `wsl.exe -d`), nie eine Eingabe in die PTY. Die
  einzige Schreibung in die PTY ist `boundSession.insertInput(text,
  contextRevision)`: sie legt Text auf die Eingabezeile und sendet **nie
  Enter** — der Nutzer liest den Befehl und führt ihn selbst aus (ein
  interaktives `gh auth login` kann nur so laufen). Sie prüft dieselben
  Bedingungen wie `run` und lehnt zusätzlich mit `busy` ab, solange ein
  Kommando läuft oder ein Vollbildprogramm die Eingabe bekäme. Der
  Prozess startet auf dem **Rechner der Sitzung**, und dort liest `fs`: Für
  eine Sitzung auf einem Remote (2.7) ist das der andere Rechner, über
  denselben Weg wie hier (2.7.1, „Läufe und Dateien"). Das Feature merkt
  davon nichts. In einem unbekannten Kontext gibt es keinen solchen
  Prozess: `run` lehnt ab, das Feature degradiert sichtbar, statt in einem
  Pfad zu laufen, von dem niemand weiß, wo er liegt. Ein Feature mit rohem
  `CommandRunner` würde in einer SSH-Sitzung Windows-Pfade übersetzen; über
  die Bindung bekommt es Kontextkorrektheit und den Schreibschutz aus
  Abschnitt 3 geschenkt.

Der Test: *Wäre der Fakt noch sinnvoll, wenn Cogno kein Terminal wäre?*
Git-Status in einem Ordner: ja → Feature. Prozessbaum unter der PTY: nein →
Core. Das Ventil: **ein Fakt mit zweitem Konsumenten wandert ins Modell.**
Braucht ein zweites Feature morgen den Git-Branch, wird der Branch Sitzungsfakt —
nicht ein Import des Git-Features.

`platform/` zu benutzen vermischt nichts: es ist generischer OS-Zugriff ohne
Produktwissen, keine Core-Schicht. Vermischung entstünde nur, wenn Features
`terminal/` oder Session-Interna anfassen — und das bleibt verboten. Für
Tests sind Plattformdienste injectable Klassen mit Stub-Providern.

Konkret: Prozess-Info ist ein **Panel in der Seitenleiste** — ein
sitzungsgebundenes Feature wie Git, das `boundSession$` folgt und den
Prozessbaum daraus liest. Einen Dialog im Kontextmenü und einen Menüeintrag
„Process Info" gibt es nicht; der Baum ist kein Modell-Fakt, sondern wird über `boundSession.processTree()` bei
jedem Aufruf frisch ermittelt. `boundSession.terminateProcess(processId)` beendet
einen Prozess dieses Baums samt allem, was er gestartet hat: mit Identitäts-Check
wie `run`, und das Backend nimmt nur Nachfahren der Shell dieses Terminals an —
nie die Shell selbst, nie eine fremde PID. Git bleibt eine vollständige
Scheibe — Ermittlung über `boundSession.run({ executable: "git", args: ["status", "--porcelain"], contextRevision })`, Tabellen, UI,
Settings — und
`mode: off` heißt: alles weg. Coding-Agents bleiben ein Ganzes.

**Achse 2 — Lebensdauer.** Sitzungsgebundene Teile in `core/session/` leben und
sterben mit der Session. Ein eigenständiger Session-Host besitzt ihre
Component-Provider; Pane-, Tab- und Workspace-Views hängen diesen Host nur ein
oder aus; das ist `core/session/host/session-host.ts`.
Sitzungsgebundene *Features* leben dagegen app-weit in einem Panel und sind
an eine Sitzung **gebunden**. Die Lebensdauer
eines Features ist immer die der Anwendung (pro Fenster, 2.6); was mit
einer Sitzung lebt und stirbt, ist per Definition Core. Worauf ein Feature
zeigt, steht in keinem Feld: niemand liest es, also gibt es keines.

Diese Unterscheidung erklärt drei Dinge, die sonst wie Probleme aussehen: warum
History/Autocomplete/Composer Component-Provider sind (korrekt, nicht kaputt),
warum das Git-Panel an eine Sitzung *gebunden* ist statt in ihr zu leben
(app-weites Panel über eine Sitzung), und warum das Protokoll eine Abfrageseite
braucht (ebendafür).

### 2.3 Ownership einer Sitzung

Ownership ist absichtlich geteilt, aber jede Entscheidung hat genau einen Ort:

- `core/workbench/` besitzt das **Wann und Wo**: Layout-Identität, Öffnen,
  Splitten, Verschieben und Schließen einer Sitzung.
- `core/session/` besitzt das **Wie**: Laufzeitstatus, Shell-Kontext,
  Kommandozeilen-Modell und den vollständigen Session-Lebenszyklus.
- `core/terminal/` besitzt ausschließlich die **Maschine**: PTY, Renderer,
  Ein-/Ausgabe und Resize.
- Eine Pane-/Layout-View hängt einen bestehenden Session-Host an einen DOM-Host
  oder löst ihn davon. Das Zerstören dieser Darstellungsview beendet keine
  Sitzung. Nur ein expliziter Close-Vorgang zerstört den Session-Host und seine
  Runtime.
- `bootstrap/` verdrahtet diese Rollen, enthält aber keine Session-Fachlogik.

Eine Session hat **zwei orthogonale Zustandsachsen**, weil der Terminal-Core
ohne DOM arbeitet: xterm 6 erzeugt `InputHandler` und `WriteBuffer` im
Konstruktor (`CoreTerminal.ts:125,141`), `write()` parst auch vor `open()`
in den Buffer; `open(element)` bringt nur Renderer, Viewport, Fit, WebGL und
Decorations. Buffer, Cursor, OSC-Handler und Marker — alles, worauf das
Modell beruht — sind headless verfügbar. (Belegt durch
`core/session/session-headless.spec.ts`, der einen unopened `Terminal` mit
`COGNO:PROMPT`-Sequenzen füttert und das Kommandozeilen-Modell daraus liest.)

**Achse A — Runtime** (besitzt `session/`):

```
allocated -> starting -> running          (PTY läuft, Core parst, Modell lebt)
                     \-> failed
running   -> exited  -> closed            (Prozess endete; Exit-Code im Zustand)
running   -> closing -> closed            (expliziter Close durch die Workbench)
running   -> takenOver                    (ein anderes Cogno zeigt die Shell, 2.7.2)
allocated -> takenOver                    (die gefundene Shell zeigt schon ein anderes)
exited    -> starting                     (eine neue Shell nach einem Ende ohne den Nutzer)
```

**Achse B — Darstellung** (steuert die Workbench über den Host):

```
detached <-> attached                     (attach(element) / detach())
```

`attach` ruft `open()` beim ersten Mal und hängt danach nur noch um;
`detach` löst den DOM-Host und gibt den WebGL-Kontext frei (der Pool in
`renderer.ts` tut das nach Sichtbarkeit) — der Core und
damit Buffer, Modell, Recorder und History laufen weiter. Was DOM braucht,
lebt nur in `attached`: Prompt-Dekoration als Overlay, Autocomplete-Panel,
Composer, Search-Highlighting. Diese Konsumenten hängen sich beim `attach`
an und beim `detach` ab; ihr Zustand (welche Marker, welche Suche) liegt im
Modell, nicht im DOM.

Größe: ein `detached` Core hat die zuletzt bekannte Pane-Größe (aus dem
Snapshot oder dem letzten `attach`), damit Wrapping und Prompt-Layout beim
späteren Anzeigen stimmen; `attach` fittet und resized die PTY, xterm
reflowt.

`exited` ist ein Fakt der Session, `closing` ein Befehl der Workbench. Bei
`exited` entscheidet die Workbench am Grund (`closesPane`): Hat der Nutzer
die Shell beendet (`exit` in der Shell, Auflegen beim Host), entfernt sie das
Pane, war es das letzte Pane des Tabs auch den Tab — und schließt danach den
Host. Jedes andere Ende lässt das Pane mit sichtbarem Zustand stehen (2.7.2).

Ein Startfehler lässt das Pane mit sichtbarem Fehlerzustand, Retry und Close
bestehen. Reparenting, Tab-Wechsel und Workspace-Wechsel verändern nur die
Darstellung beziehungsweise Layout-Identität; eine laufende Session wird dabei
nicht neu gestartet.

Beim Laden oder Wiederherstellen eines Workspaces werden die zugehörigen
Sessions sofort gestartet (`running`), auch in nicht sichtbaren Tabs und
Panes — sie sind `detached`, nicht Platzhalter: die Shell läuft, Kommandos
werden erfasst, der Tab-Titel aktualisiert sich. Sichtbar werden nur die
Panes des aktiven Tabs `attached`. Das begrenzt zugleich die
WebGL-Kontexte auf die sichtbaren Panes.

Eine Ausnahme: Eine wiederhergestellte Session **mit gespeichertem
Scrollback** startet ihre Shell erst, wenn ihr Pane zum ersten Mal
angezeigt wird. Der Scrollback muss in ein geöffnetes Terminal in seiner
endgültigen Größe geschrieben werden, bevor die Shell zeichnet — sonst malt
sie (ConPTY besonders) über ihn, statt unter ihm zu beginnen. Bis dahin
bleibt der Snapshot die Beschreibung der Session: Speichern liefert ihn
unverändert zurück, nicht den noch leeren Puffer.

### 2.4 Kommandodaten (`core/command-log/`): Recorder, Abfrage, Sichten

Erfassung und Nutzung sind getrennt (Entscheidung 6), und kein Konsument
setzt eigene SELECTs ab. Drei Rollen, drei Orte:

1. **Recorder** (`core/session/`, sitzungsgebunden). Abonniert das
   Sitzungsmodell (Kommando-Beginn/-Ende, Exit-Code, cwd, Shell-Kontext) und
   ruft die Schreib-API. Er kennt keinen Konsumenten und liest nie. Er ist die
   einzige Stelle, die aus Shell-Ereignissen Datensätze macht. Schreibt
   asynchron und darf die Sitzung nicht bremsen.
2. **Kommandodaten** (`core/command-log/`, übergreifend). Besitzt die Tabellen
   `command*`, `command_log`, `command_stat`, `command_transition_stat`,
   `command_pattern*`, `path`, `dir_stat`, `shell_context`, `command_fts` und
   ihre Migrationen. Zwei API-Seiten:
   - **Schreiben** (`CommandLogWriter`): `upsertCommandExecution`,
     `upsertWorkingDirectory`, `upsertCommandTransition`, Import
     (`bulkImportCommands`), Löschen — plus die **Feedback-Schreiber**
     `markCommandSelected`, `markDirectorySelected`, `confirmLivePattern`,
     `markCommandPatternSelected`. Feedback ist auch Erfassung (Nutzerverhalten
     statt Shell-Ereignis), nur ein anderer Absender.
   - **Lesen** (`CommandLogReader`): `searchCommands`, `getRecentCommands`, `searchDirectories`,
     `searchCommandPatterns`, Übergangs-Statistik, FTS. Kein Konsument setzt
     eigenes SQL ab.
   Abgeleitete Daten (Statistik, Übergänge, Pattern-Mining) werden hier
   gepflegt, nicht beim Konsumenten — sie sind Funktionen des Logs.
3. **Sichten** — lesen nur, jede ein eigenes Submodul:
   - `core/session/history/` — das Dropdown mit Scopes Global/Dir/Tab
     (sitzungsgebunden, weil Tab- und Dir-Scope die Sitzung brauchen),
   - `core/session/autocomplete/` — Orchestrierung (Debounce, Timeout je
     Provider, Zusammenführen, Highlighting), die Suggestoren als Provider
     und das Panel; besitzt das **Suggestion-Modell**,
   - Statistik (künftig, Feature, übergreifend),
   - jede weitere Sicht, die dazukommt.

   Der Recorder ist ebenfalls ein eigenes Submodul, `core/session/recorder/`.
   History und Autocomplete importieren sich nicht gegenseitig; beide
   importieren `command-log/` (Lese-API und das **Kommando-Modell**, das
   dort liegt) — „gemeinsamer Fachbereich" heißt gemeinsame Daten, nicht
   gemeinsamer Lebenszyklus.

Der Recorder liegt in `core/session/recorder/`, die Abfrage-API in
`core/command-log/command-log.api.ts` (sitzungsgebunden erreichbar über
`core/session/command-log/`). Die
History speichert jedes Kommando, auch Tippfehler — dort sucht man sie, um sie
zu korrigieren. Das Autocomplete bekommt nur, was es vorschlagen darf: der
Recorder schreibt dann zusätzlich die Ranking-Zeile (`command_stat`) und den
Übergang, sonst nur die Log-Zeile (`appendCommandExecution`). Nicht
vorgeschlagen wird ein Kommando, das die Shell nicht gefunden hat
(`commandExists`). Das meldet die Shell selbst nach der Ausführung — bash und
zsh über Exit 126/127, PowerShell über eine neue `CommandNotFoundException` —,
nicht eine nachträgliche Prüfung des ersten Worts. Danach greift die
Rückkehrcode-Regel aus der Config: `autocomplete.allowed_return_codes` (leer =
kein Filter, der Auslieferungszustand; `[0]` = nur erfolgreiche Kommandos) und
`autocomplete.allowed_return_codes_by_command.<kommando>` als Ausnahme je
erstem Wort (`grep = [0,1]`, weil Exit 1 dort „nichts gefunden" heißt). Der
Recorder liest die Config bei jeder Entscheidung, ein Reload wirkt sofort.
Der Degradationspfad „DB fehlt" liegt einmal in `command-log/`; jede Sicht sieht
dann eine leere, aber gültige Datenquelle.

**Backpressure und Health.** „DB fehlt → leere gültige Datenquelle" ist der
einfache Fall. Die anderen beiden — DB langsam, DB kaputt nach dem Start —
brauchen Regeln, die aus Abschnitt 4 folgen:

- **Begrenzte Queue** je Session (`SessionCommandLog`, 256 Einträge). Der
  Recorder schreibt asynchron; ist die Queue voll, gilt die
  **Überlaufregel „ältestes verwerfen"** — das jüngste Kommando ist für
  History und Autocomplete das wertvollste, und die Sitzung wird unter
  keinen Umständen gebremst. Jeder Verlust wird gezählt
  (`CommandLogHealthTracker`, `command-log/command-log.health.ts`).
- **Schreibfehler:** ein fehlgeschlagener Schreibvorgang wird einmal
  wiederholt; schlägt er erneut fehl, zählt er als verloren und wird mit
  der Zahl der bisherigen Verluste an den Error-Reporter gemeldet — die
  Benachrichtigung kommt einmal, bis wieder ein Schreiben gelingt. Nach
  drei Fehlern in Folge wartet der Log mit wachsendem Abstand; ein Erfolg
  setzt das zurück — Degradation ist reversibel.
- **Atomare Statistik:** `command_stat`, `dir_stat`,
  `command_transition_stat` werden ausschließlich mit
  `INSERT … ON CONFLICT DO UPDATE SET count = count + 1`-Anweisungen
  fortgeschrieben, nie mit Lesen-Rechnen-Schreiben in TypeScript. Mehrere
  Fenster (2.6) und mehrere Sessions schreiben so ohne Lost Updates; ein
  Batch ist eine Transaktion, SQLite serialisiert Schreiber im WAL-Modus.
  Pattern-Mining, das nicht als Einzelanweisung geht, läuft als
  Hintergrundjob über das Log, nicht im Schreibpfad.
- **Lesefehler:** Schlägt eine Abfrage fehl, liefert die Lese-API leer —
  wie ohne Log — und meldet den Fehler einmal je Fehlerserie, nicht bei
  jedem Tastendruck. Ein langsamer Suggestor blockiert das Panel nicht: das
  Timeout je Suggestor im Autocomplete macht ihn für diesen Durchlauf
  `rejected`.



### 2.5 Sitzungs-Wiederherstellung

Ziel: nach einem Neustart stehen offene Workspaces, Tabs, Panes und die
Sitzungen wieder da. Die Matrix legt die Rollen fest: `workbench → session`
ist erlaubt, also lebt der **Serializer in der Workbench** und fragt jede
Session nach ihrem Anteil. Zuerst aber die Ehrlichkeit, was „wieder da"
heißen kann — nach einem Neustart existieren PTY, SSH-Verbindung und
laufendes Kommando **nicht mehr**. Drei Dinge sind zu unterscheiden:

| | Was | Wird… |
|---|---|---|
| **Neue Shell-Runtime** | Profil, Start-cwd, Titel-Override | neu gestartet — ein frischer Prozess mit frischer Umgebung, frischem Token, neuem Handshake |
| **Wiederhergestellte Darstellung** | Scrollback als Text | eingespielt, sichtbar als Vergangenheit |
| **Nicht wiederherstellbarer alter Prozess** | Kontext-Zeitachse, Capabilities, unterbrochenes Kommando, Umgebung, Programmtitel | **nicht** wiederhergestellt; das unterbrochene Kommando steht als abgebrochen im Command-Log |

Die neue Shell-Runtime startet aus dem Pane-Layout der Workbench (Profil,
Start-cwd, Titel-Override). Einen Remote-Kontext der beendeten Sitzung stellt sie nie
wieder her — den aktuellen Kontext bestimmt allein der neue Handshake (2.1).

Der `SessionSnapshot` (`session/host/session-snapshot.ts`, von der
Workbench gespeichert, nicht interpretiert) trägt nur die Darstellung:

- **`scrollback`** — der Puffer als Text mit SGR-Farben, serialisiert von
  `scrollback-serializer.ts` (nicht vom SerializeAddon: dessen
  Cursor-Restore-Schluss hat die Live-Sitzung beim Abspielen beschädigt), ohne
  Alt-Screen-Inhalt, auf `general.session_restore.max_lines` (Default 1000) begrenzt;
  entfällt bei `general.session_restore.scrollback = off` (Config, global) oder wenn
  das Terminal per Aktion `exclude_from_restore` ausgenommen ist. Die
  verdeckten Marker-Zeilen (`^^#<id>`) bleiben erhalten — ihre ids in einen
  Bereich verschoben, den die neue Sitzung nie vergibt — und werden samt den
  Kommando-Metadaten nach dem Abspielen neu verankert, damit die
  Prompt-Dekoration der alten Kommandos wieder erscheint. Nach dem Restore
  steht er als **Vergangenheit** im Buffer, durch eine Trennlinie (eine
  Dekoration auf einer verdeckten Sentinel-Zeile, die beim nächsten Aufnehmen
  wieder herausfällt) vom neuen Prompt getrennt.
  **Der wartende Prompt, auf dem die Sitzung geschlossen wurde, gehört nicht
  dazu:** er ist eine Leerzeile, die Marker-Zeile und eine leere Eingabezeile,
  und die neue Sitzung druckt ihren eigenen — abgespielt stünde der alte als
  zweiter, toter Prompt darüber. Er wird beim Aufnehmen abgeschnitten, samt
  seinen Kommando-Metadaten, und ebenso beim Abspielen (für Snapshots, die ihn
  noch enthalten). Steht hinter dem letzten Marker etwas — getippte Eingabe,
  die Ausgabe eines laufenden Kommandos —, ist das Verlauf und bleibt.
- **`commands`** — die Metadaten jedes Prompts (Verzeichnis, Rechner,
  Nutzer), damit die Prompt-Dekoration der alten Kommandos wieder erscheint.
- **Nicht enthalten:** die Kontext-Zeitachse der beendeten Sitzung — bewusst, es gibt
  keinen Leser dafür. Ein Kommando, das beim Beenden noch lief, trägt die
  Session schon beim Beenden als **abgebrochen** ins Command-Log ein; nichts
  wird erneut gestartet. Ebenso nicht: die Umgebung (Rust baut sie beim Spawn neu, inklusive
  neuem `COGNO_SESSION_TOKEN`), Capabilities (kommen vom neuen Handshake),
  laufende Bindungen, Cursorposition, Eingabezeile.

**Vertraulichkeit.** Scrollback kann Passwörter, Tokens und vertrauliche
Ausgaben enthalten. Das Command-Log speichert bereits Kommandozeilen,
Scrollback vergrößert die Fläche aber deutlich. Deshalb: Alt-Screen wird nie
persistiert, die Persistenz ist global abschaltbar und je Terminal
ausschließbar, das Limit ist klein, und der Snapshot wird beim Schließen
einer Session oder eines Workspaces gelöscht, nicht nur überschrieben. Beim
Start werden verwaiste Snapshots (ohne zugehörige Layout-Zeile) entfernt.
Die Datenbank bleibt lokal und unverschlüsselt wie die History; wer mehr
braucht, schaltet ab.

**Ablauf.** Sichern in zwei Phasen: erst **einsammeln** — Layout aus der
Workbench, dann asynchron je Host `snapshot()` (der Scrollback wird in
Leerlaufzeit serialisiert, nicht im Eingabepfad) — und erst wenn alle
Teile im Speicher liegen, **eine kurze Schreibtransaktion**. Keine offene
Transaktion über einem `await`. Auslöser: Ausgabe im aktiven Workspace mit
Debounce (und, solange die Ausgabe nicht abreißt, spätestens alle 30 s),
Workspace-Wechsel (der verlassene), Beenden (alle offenen, mit Zeitbudget;
was nicht rechtzeitig serialisiert ist, wird ohne Scrollback gespeichert).
Die Speichervorgänge eines Fensters laufen nacheinander, und jeder sammelt
erst ein, wenn er an der Reihe ist: Rust führt gleichzeitige Schreibbefehle
in keiner festen Reihenfolge aus, ein älterer Stand könnte sonst zuletzt
schreiben und gewinnen.
Welche Workspaces offen sind und welcher aktiv, steht an der
`workspace`-Zeile (`is_open`, `is_active`) und wird bei jedem Aktivieren
und Schließen in einem Statement nachgeführt. Wiederherstellen: jeder
Workspace, der offen war, bekommt seine Laufzeit zurück — der aktive
sichtbar, die anderen im Hintergrund —, je Pane ein Host mit
`restore(snapshot)`: Scrollback in den Core schreiben, Trennzeile, dann PTY
starten — beim ersten Anzeigen des Panes (2.3). Die Session ist passiv: sie kann sich
beschreiben und aus einer Beschreibung entstehen, speichert nichts selbst
und kennt keine Tabelle.

`terminal_session` gehört der Workbench (Workspace-Modul,
`workspace.repository.ts`). Der Snapshot ist darin eine Spalte, deren
Inhalt `session/` bestimmt und versioniert; alte Versionen werden gelesen,
unlesbare als „Darstellung nicht wiederherstellbar" behandelt — die Shell
startet trotzdem. Die Tabellen-Migration bleibt bei der Workbench.

**Eine Terminal-ID, eine Sitzung, ein Pane.** Sessions, Snapshots,
Notifications und Aktionen sind über die nackte Terminal-ID gekeyt, nicht
über `(workspace, terminal)`. Die ID ist deshalb global eindeutig, und drei
Stellen halten das:

- **Schreiben.** Ein Workspace persistiert nur seine eigene Laufzeit. Ein
  neuer Workspace entsteht als *Kopie* des Layouts des aktiven (Tabs, Splits,
  Verzeichnisse) mit frischen Tab-IDs und **ohne** Terminal-IDs — beim
  Aktivieren öffnet er neue Shells; der aktive behält seine Sitzungen. Eine
  Laufzeit wird nie verschoben.
- **Speichern.** `terminal_session` hat `terminal_id` als Primärschlüssel
  (Migration 003): ein Snapshot unter zwei Workspaces scheitert laut statt
  still das falsche Terminal wiederherzustellen.
- **Auslegen.** `GridListService` ist die einzige Stelle, die Terminal-IDs in
  Panes setzt. Beim Wiederherstellen eines Layouts bekommt ein Pane, dessen
  persistierte ID in irgendeinem Workspace schon ausgelegt ist, eine neue ID
  und einen `console.error` — Daten aus älteren Versionen heilt der Start
  außerdem einmalig (`repairDuplicateIds`: Tab- und Terminal-IDs, der
  verwaiste Snapshot wird verworfen).

### 2.6 Fenster

Ein Tauri-Fenster ist eine eigene Webview mit eigener Angular-Instanz. Zwei
Fenster teilen keinen JS-Zustand: jedes hat seine eigene Workbench, eigene
Session-Hosts, einen eigenen Feature-Host. Geteilt ist nur der Rust-Prozess —
und der ist fensterunabhängig: ein Host, der alle PTYs hält (2.7), eine
Datenbank.
Nachrichten an die Fenster routet `window_registry.rs` (Entscheidung 2),
statt sie per `app.emit` an *alle* Fenster zu senden.

Entscheidungen:

1. **Identität ist vierteilig:** `{windowId, workspaceId, tabId, sessionId}`.
   `windowId` ist das Tauri-Label. Alles, was ein Ziel adressiert
   (Notifications, `navigateToTerminal`, CLI mit `terminalId`), trägt es.
2. **Rust ist der Besitzer alles Prozessglobalen** und die einzige Stelle,
   die alle Fenster kennt: PTYs, Datenbank, CLI-Empfang,
   Config-Watcher, OS-Notification-Klicks,
   Selbst-Update (`updater.rs`: ein Prüf-, Download- und Installationszustand
   für die ganze App). Welches Fenster zu einem Terminal gehört, steht
   an zwei Stellen, weil die App mit dem Host nur über sein Protokoll
   spricht: Die App führt eine Tabelle Terminal → Fenster und Host
   (`hosts/routes.rs`), aus der sie Nachrichten zustellt, und die Session im
   Host trägt das Label als ihr Fenster (2.7), damit er sie beim
   Verschwinden des Fensters freigibt. Beide entstehen beim Spawn und vergehen mit der
   Sitzung. Rust routet:
   Nachricht mit `terminalId` → `emit_to` an das Fenster dieses PTY; globale Aktion ohne Ziel → das fokussierte Fenster;
   Config-Änderung und Update-Zustand → Broadcast (die Fälle, in denen
   Broadcast richtig ist: prozessweiter Zustand, den jedes Fenster zeigt).
   Der Updater (`core/workbench/updater/`, Workbench und kein Feature: die
   Anwendung aktuell zu halten hat keinen Modus) fragt aus jedem Fenster nach Prüfungen,
   von sich aus nur solange `general.update_check` an ist (Default aus; die
   Antwort kommt aus dem Willkommensbildschirm, 5); Rust
   beantwortet dicht aufeinanderfolgende aus dem letzten Ergebnis und lädt
   nie doppelt. Vorabversionen sind kein eigener Build: Der Server führt zwei
   Feeds, die neueste Version für alle und die neueste überhaupt, beide auf
   dieselben Dateien. `general.update_prereleases` (Default aus) wählt den Feed. Jede
   Änderung geht sofort an Rust, auch wenn `update_check` aus ist: Rust verwirft
   das bisherige Angebot und alles, was noch dafür läuft, geht aber nicht von
   sich aus online. Die Ankündigung einer neuen Version ist eine globale Aktion
   ohne Ziel: einmal je App und Version, an das fokussierte Fenster.
   **Beenden koordiniert Rust über alle Fenster, und Beenden gewinnt**
   (`window.rs`, `QuitState::prepare`): erst fragt ein Fenster nach dem
   anderen nach (Busy-Guard, das Fenster kommt dafür nach vorn), dann
   speichern alle gleichzeitig ihre Sessions, dann endet der Prozess. Das
   ist der eine Weg, auf dem Cogno sich selbst beendet: die Aktion `quit`
   (`window_prepare_quit`) und der Neustart in ein Update
   (`updater_install`) gehen beide hindurch und unterscheiden sich nur im
   Ende — Exit oder Restart. „Beenden“ im Dock von macOS geht denselben Weg:
   Cogno lehnt ab und beendet sich selbst. Endet die Sitzung des Nutzers
   (Abmelden, Neustart, Ausschalten), wird nur gespeichert und nicht gefragt:
   ein Nein bräche das Abmelden ab. Laufende Befehle gelten dabei nicht als
   abgebrochen, denn das Ende kann noch ausfallen. Angekündigt wird das je System anders
   (`system_quit/`): macOS und Windows fragen die App, unter Linux melden es
   das Desktop-Portal und logind.
   Beim Update steht er vor der Installation,
   weil der Installer unter Windows den Prozess selbst beendet. Nur
   ein Nein des Nutzers hält Cogno offen. Ein Fenster, das den Empfang nicht
   binnen Sekunden bestätigt, das beim Speichern über die Zeit geht, das
   geschlossen wird oder dessen Schritt fehlschlägt, zählt als Ja — ein
   technischer Fehler lässt die App nie hängen. Die Fristen zählen ab der
   Anfrage, gemeinsam gefragte Fenster werden also gemeinsam abgewartet. Auf eine offene Nachfrage
   wird dagegen so lange gewartet, wie das Fenster lebt: der Nutzer
   entscheidet. Jede Anfrage geht per `emit_to` an genau ein Fenster, das
   sie auf sich selbst hört (nicht global — ein globaler Listener bekäme
   jede Anfrage jedes Fensters); den Empfang bestätigt und das Antworten
   übernimmt `platform/window.ts`, die Workbench gibt nur ihre
   Entscheidung. Während des Beendens entstehen keine neuen Fenster. Diese Routing-Schicht liegt in Rust und auf der TS-Seite in
   `platform/`: alles, was Rust an ein Fenster schickt (Quit-Anfragen,
   Fragen eines Laufs, CLI-Aktionen, Nachrichten eines Terminals, das Ende
   eines PTY, die Update-Ankündigung, Klicks auf Benachrichtigungen), wird über
   `platform/window-events.ts` gehört, nie über ein globales `listen`.
   Keine Schicht darüber weiß, wie viele Fenster es gibt — sie sieht nur
   Nachrichten für sich.
3. **Eine Session gehört dem Fenster, dessen Webview ihren xterm-Core
   hält.** Der PTY-Prozess lebt in Rust; nur der Buffer ist im JS-Heap.
   Der Host merkt sich am PTY das Fenster, das ihn gestartet hat (als
   Besitzer, je Client), und gibt ihn damit frei, wenn die App meldet, dass
   dieses Fenster verschwunden ist (Entscheidung 4). Weil der Besitzer am
   PTY steht, entscheidet das Aufräumen im Host unter demselben Lock wie
   der Spawn, welche Sessions dem Fenster gehören. „Pane in anderes Fenster" ist damit kein Umhängen,
   sondern ein Restore (2.5): Snapshot im Quellfenster, neuer Core im
   Zielfenster, Übernahme derselben PTY über `terminalId` – dabei zieht
   das gemerkte Fenster des PTY mit um. Die Architektur trägt das; geplant
   ist es nicht (Abschnitt 8).
4. **Ein Workspace ist in höchstens einem Fenster offen.** Öffnet man ihn
   aus einem anderen, fokussiert Rust das Fenster, das ihn hält
   (`workspaceId → windowId` in der `WindowRegistry`). Ein Fenster zu
   schließen hat zwei Hälften. Die Workbench entscheidet und sichert: sie
   fragt nach (Busy-Guard), speichert die Sessions und schließt dann das
   Fenster — ihre Sessions beendet sie dabei nicht selbst. Rust räumt auf,
   und zwar an genau einer Stelle, dem `Destroyed` des Fensters: es gibt
   dessen PTYs und Workspaces frei, gleich ob das Fenster ordentlich
   geschlossen wurde oder verschwunden ist (Absturz, hartes Schließen).
   Die PTYs gibt es auf einem eigenen Thread frei, damit die anderen
   Fenster nicht warten, und wartet ihn beim Exit ab, damit keine Shell
   die App überlebt (mit `general.background` wird das letzte Fenster nur
   versteckt, Punkt 8); ein Spawn, der noch lief, als das Fenster ging, wird
   verworfen, statt eine wiedergeöffnete Session gleicher `terminalId` zu
   ersetzen.
5. **Feature-Host und Status sind pro Fenster.** `mode` ist global (Config),
   der Runtime-Status nicht — ein Feature kann in einem Fenster `failed`
   sein und im anderen laufen. Deklarationen laufen pro Fenster idempotent;
   die DB-Migrationen sind durch Checksumme und Einzeltransaktion mehrfach
   ausführbar.
6. **Notification in ein anderes Fenster:** der Dispatch des Quellfensters
   sieht am Ziel `windowId ≠ eigenes` und ruft
   `platform.window.reveal(windowId, {workspaceId, tabId, sessionId})`; Rust
   fokussiert das Fenster und `emit_to` liefert das Ziel an dessen
   Workbench, die wie bei einem lokalen Reveal springt. OS-Notifications
   tragen die volle Identität; der Klick landet in Rust und geht denselben
   Weg.
7. **Command-Log und Datenbank:** mehrere Fenster schreiben in dieselbe
   SQLite über Rust; WAL und die Einzeltransaktionen des Recorders reichen.
   Side-Menu- und Workspace-Zustand sind pro Fenster gespeichert
   (`windowId` als Spalte, „letztes Fenster" als Default beim Start).
8. **Wie lange Cogno und der Rechner bleiben** steht in `general` und
   gehört der Workbench, nicht einem Feature: Ein Feature, das aus ist,
   führt nichts aus und könnte Rust nichts sagen. `AppLifetimeService`
   (`core/workbench/window/`) sagt beide Schalter aus jedem Fenster, ab dem
   ersten Laden der Config, jede Änderung einmal und in Reihenfolge, über
   `platform` (`Background`, `KeepAwake`). Rust hält je Schalter einen
   Zustand für die ganze App; derselbe Wert ein zweites Mal ändert nichts.
   - **`general.background`:** Cogno startet bei der Anmeldung mit
     `--background` (Plugin `autostart`, unter macOS ein Launch Agent) und
     baut dann das erste Fenster unsichtbar: es lädt und läuft wie jedes
     andere, ohne Fenster im Dock. Das Tray-Symbol (`background.rs`) hat nur
     „Open Cogno“ und „Quit Cogno“, ohne Status. Schließt der Nutzer das
     letzte Fenster auf dem Bildschirm (ein minimiertes zählt dazu),
     versteckt Rust es nur (`background_hide_window`): Webview, Sessions und
     Shells laufen weiter, also fragt niemand nach, es wird nur gespeichert.
     Damit macOS das versteckte Fenster nicht anhält, ist seine Drosselung
     aus (`background_throttling`). Jedes andere Fenster schließt wirklich,
     und seine Shells enden; so bleibt auch ohne Tray-Symbol nichts
     unerreichbar zurück. Geht das letzte Fenster doch einmal verloren,
     verhindert Rust das Ende der App (`ExitRequested` ohne Code; ein
     Beenden über `QuitState::prepare` hat einen Code und endet). Beim
     Beenden zeigt sich ein verstecktes Fenster wieder, wenn es nach
     laufenden Programmen fragen muss. „Open“, ein zweiter Start und unter
     macOS ein Klick auf die App (`RunEvent::Reopen`) zeigen jedes versteckte
     Fenster wieder, das zuletzt benutzte vorn, oder bauen eines. Ist der Schalter aus, entfernt Rust Tray und Autostart.
     Gibt es kein Tray (aus oder fehlgeschlagen) und kein sichtbares
     Fenster, zeigt es eines, damit Cogno nie unerreichbar im Hintergrund
     bleibt. Ob Cogno im Dock steht, folgt an einer Stelle den sichtbaren
     Fenstern (`commands/window.rs`: `reveal`, `sync_dock`). Ein verstecktes Fenster
     liest die Config weiter; nur ganz ohne Fenster gilt eine Änderung erst
     mit dem nächsten.
   - **`general.keep_awake`:** Cogno verhindert den Ruhezustand bei
     Inaktivität, solange es läuft. Der Bildschirm darf ausgehen und die
     Sitzung darf gesperrt sein. Die App hält pro Prozess höchstens eine
     Anforderung (`keep_awake.rs`, Bibliothek `keepawake`), in einem eigenen
     Thread, weil Windows sie an den Thread bindet, der sie gesetzt hat. Der
     Schalter aus gibt sie frei, beim Beenden gibt das System sie mit dem
     Prozess frei.

---

### 2.7 Hosts und Sitzungen

Der Rust-Teil besteht aus drei Crates. **`cogno-host`**
(`src-tauri/crates/cogno-host/`) ist alles, was auf dem Rechner laufen muss,
auf dem die Shell läuft: PTYs mit Flow-Control, Shell-Start und Umgebung,
Login-Umgebung, Line-Editor-Kanal, die Prozesse unter einer Shell, die
installierten Shells, Läufe ohne Terminal und die Dateien der Sitzungen. Es
importiert kein Tauri und kennt weder Fenster noch Webview. **`cogno-pairing`**
(`src-tauri/crates/cogno-pairing/`) ist das Koppeln (2.7.3): die Identität des
Rechners, die gekoppelten Rechner, der Endpunkt samt Ankündigung, der Handschlag
und das Annehmen von Verbindungen. Es kennt den Host, aber weder Tauri noch
Fenster, noch wie ein Fehler in der Webview heißt; was geschieht, sagt es über
`PairingEvents`. Die **App** (`src-tauri/src/`) ist der Rest: Fenster, Datenbank,
Config, Askpass, Anmeldungen, Updater, das Anwählen gekoppelter Rechner
(`dial.rs`) und die Fehlercodes für die Webview (`command_error.rs`).

Der Entwurf für Rechner ohne App (2.7.4) bringt ein viertes Crate dazu.

Dieser Abschnitt hat vier Teile: der Host und sein Protokoll (2.7.1), wie
das Frontend Hosts und Sitzungen führt (2.7.2), wie zwei Rechner sich
koppeln und verbinden (2.7.3), und ein Rechner ohne App (2.7.4). Vorab die Begriffe; rund um Hosts heißt jede
Sache überall gleich, in Rust wie in TypeScript:

| Begriff | Bedeutung | Im Code |
|---|---|---|
| Rechner, Remote | Ein Rechner, auf dem Shells laufen. Ein Remote ist ein anderer, gekoppelter Rechner. Erkannt wird er an seiner ID (Panes, Verbindungen und die Historie nennen sie); sein Name ist nur, wie der Nutzer ihn nennt, und frei zu ändern | `paired.json`, `RemoteHost` |
| Koppeln | Zwei Rechner lernen sich einmal kennen und speichern einander, zwischen zwei Apps in beide Richtungen. Entkoppeln wirkt auf beiden Seiten; entfernt ein Server jemanden, hört der es erst beim nächsten Versuch | `pairing/`, `PairingPort` |
| Server | Ein Remote ohne App: Er wird erreicht und erreicht niemanden (2.7.4, Entwurf) | `cogno-server`, `paired-servers.json` |
| Verbinden | Jeder spätere Zugriff auf einen gekoppelten Rechner, ohne Rückfrage dort | `host_connect`, `RemoteHostsService` |
| Annehmen | Die App nimmt die Verbindung eines gekoppelten Rechners an und gibt sie ihrem Host | `pairing/` |
| Host | Was auf einem Rechner die Shells hält: die Struktur `Host`, in der App dieses Rechners. Als Feld eines Panes, Backends oder Shell-Kontexts die ID eines Remotes; fehlt sie, ist es dieser Rechner | `Host`, `Pane.host`, `SessionBackend.host` |
| Sitzung | Eine Shell samt PTY auf einem Host, geschlüsselt nach der Terminal-ID. Im Frontend steuert sie ein `SessionHost`; Variablen, die einen halten, heißen `session` | `Session`, `SharedSession`, `SessionHost`, `TerminalId` |
| Client | Ein Cogno, das mit einem Host spricht, mit allen seinen Fenstern: eine Verbindung, mit ID und Namen aus ihrem Hello. Es ist die App dieses Rechners oder das Cogno eines anderen | `Client`, `ClientId`, `ClientHello` |
| Besitzer | Wem eine Sitzung gehört: dem Fenster der App dieses Rechners, das sie startete – sie endet mit ihm –, oder dem gekoppelten Rechner, der sie hier startete | `SessionOwner`, `Owner`, `WindowClosed` |
| Leihen | Das Cogno eines anderen Rechners zeigt eine Sitzung, die ihm nicht gehört; sie bleibt die ihres Fensters | `PtyAttach` eines anderen Rechners |
| Platz | Wo eine Sitzung im Cogno sitzt, dem sie gehört: Workspace, Tab, Teilungen bis zum Pane, Titel, Verzeichnis | `SessionPlacement`, `PtyPlace` |
| Starten | Eine neue Shell beginnen: auf diesem Rechner, oder auf einem Remote nach einem Profil, das er anbietet | `PtySpawn`, `StartShell` |
| Andocken, Abhängen | Ein Client zeigt eine laufende Sitzung, oder nicht mehr; nur im Protokoll. Das Einhängen einer Ansicht ins DOM heißt `mount` | `PtyAttach`, `PaneClosed`, `Attached` |
| Wer zeigt | Aus Sicht des fragenden Clients: niemand, er selbst, ein anderer. Das Remote-Panel unterscheidet für sich dieses Fenster, ein anderes Fenster dieses Cognos und ein anderes Cogno | `Attached::{Nowhere, ThisClient, OtherClient}`, `RemoteShell.shown` |
| Zeigen | Was der Nutzer im Remote-Panel will: zum Pane gehen, zurückholen oder einen Tab öffnen | `RemoteShellsPort.show` |
| Übernommen, zurückgegeben | Ein anderer Client dockte an; der ließ wieder los | `Shown::Other`, `Shown::Nobody { yours }`, Fakt `handedBack` |
| Folgen, Stand | Ein Fenster hört, wie eine Sitzung für es steht, ganz und mit Version, nach jeder Änderung | `PtyFollow`, `SessionView`, `PtySessionState`, `pty-session-state` |
| Mitlesen | Ein Fenster sieht eine Sitzung, die ein anderer Client zeigt, in dessen Größe; es tippt nichts und gibt keine Größe | `PtyWatch`, `PtyWatchedResized`, `pty_watch`, `ReadAlong` |
| Wer liest mit | Wer eine Sitzung zeigt, hört, welche Fenster sie mitlesen, und kann das beenden; ein Fenster, das aufhört, sagt es | `SessionView.readers`, `PtyStopReadAlong`, `SessionView.stopped`, `PtyUnwatch`, `Pty.onReaders` |
| Zurückholen | Eine übernommene Sitzung hier wieder zeigen | `takeBack`, `ReattachTerminal` |
| Beenden | Eine Sitzung auf Wunsch enden lassen, vom Remote-Panel aus | `PtyKill`, `host_kill_session` |
| Pane geschlossen | Ein Pane ist endgültig weg. Seine Shell endet, wenn sie dem Fenster oder dem Rechner gehört und niemand sonst sie zeigt; sonst wird sie losgelassen | `PaneClosed`, `pty_pane_closed` |
| Ende | Eine Sitzung endete, mit Grund | `SessionView.ended`, `ExitReason`, `TerminalExit`, `pty-exit` (Verbindung) |
| Auflegen | Die App beendet eine Verbindung selbst, auf Wunsch des Nutzers oder beim Beenden | `HostConnection::hang_up`, `Ending::HungUp`, Ende `hungUp` |
| Strom | Der Ausgabekanal eines Andockens | `StreamId` |
| Weitergabe | Was ein Prozess eines Rechners einem Cogno sagt, über den Host dieses Rechners: eine Frage mit Antwort | `relay.rs`, `Ask`/`Asked`/`Answer`, `OwnPrompts`, `once` |

#### 2.7.1 Der Host und sein Protokoll (Rust)

**Der Host läuft in der App**, einer je Nutzer und Rechner, und lebt so lange
wie sie. Die App spricht mit ihm trotzdem nicht direkt, sondern als einer
seiner Clients über eine Verbindung; das Cogno eines anderen Rechners ist ein
weiterer. So gibt es einen Weg für alle.

Der Host hat genau einen Eingang und einen Ausgang (`protocol.rs`):

- **`Host::handle(client, Request) -> Reply`** beantwortet eine Anfrage (PTY
  starten, schreiben, Größe, beenden, quittieren; andocken, trennen,
  Sitzungen auflisten; Prozessbaum; Shells auflisten; einen Prozess ohne
  Terminal laufen lassen, Dateien lesen und beobachten). Die Tauri-Kommandos
  der App sind nur noch Hüllen, die eine Anfrage bauen.
- **Ein `Client`** hat eine ID, den Namen aus seinem Hello und einen
  **`EventSink`**, der nimmt, was der Host für ihn meldet: Ausgabe einer
  Sitzung unter dem Strom, den er beim Start oder Andocken genannt hat, und
  wie die Sitzung für jedes seiner Fenster steht, das ihr folgt (unten). Die
  App reicht die Ausgabe an den Webview-Channel dieses Stroms und den Stand
  per `emit_to` an das Fenster (`src-tauri/src/hosts/`).

Auf diesem Rechner wie auf einem anderen läuft damit jeder Aufruf über
Anfrage und Ereignis, über dieselbe Art Verbindung (`host_connection.rs` in
der App). Einen zweiten, direkten Weg der App zu ihrem eigenen Host gibt es
nicht.

**Eine Sitzung hat einen Besitzer, wer immer sie zeigt.**
Im Host ist eine Sitzung eine Shell mit ihrer PTY; ein Client ist höchstens
*angedockt*. Daraus folgt:

- **Ausgabe geht immer in den Behalt** (`kept_output.rs`): das Ende des
  Byte-Stroms, wie die Shell ihn schrieb, begrenzt auf die Menge, um die ein
  Client ohnehin zurückliegen darf, gekürzt an einer Zeilengrenze. Ist ein
  Client angedockt, geht sie zusätzlich an ihn, unter Flusskontrolle. Ohne
  Client wartet nichts: die Shell läuft weiter. Eine Quittung (`PtyAck`)
  nennt ihren Strom; die eines früheren Andockens zählt nicht. Ebenso nennt
  die Quittung des Webviews an die App den Kanal, über den die Ausgabe kam.
- **Andocken** (`PtyAttach`) spielt zuerst den Behalt ab, dann kommt, was die
  Shell schreibt. Der Host ist dabei kein Terminal-Emulator. Er liest im
  Strom nur die Sequenzen mit, die einen Modus schalten (Alt-Screen, Maus,
  Bracketed Paste, Cursor, Tastaturmodi, Umbruch, Scrollbereich), und nennt,
  was gilt: die Modi nach dem Abspielen, den Scrollbereich davor (er setzt den
  Cursor), auch wenn ihre Einschalt-Sequenz längst aus dem Behalt
  gefallen ist. Ein Reset (`ESC c`) setzt alle zurück, ein Soft-Reset
  (`CSI ! p`) die, die er auch im Terminal zurücksetzt. Prompt-Marker, cwd
  und Kommando-Grenzen entstehen im Frontend beim Abspielen von selbst neu;
  das Sitzungsmodell bleibt dort.
- **Abgespielt wird in der Größe, für die geschrieben wurde.** Der Behalt führt
  mit, ab welcher Stelle welche Größe galt. Das Abspielen besteht aus Stücken,
  die ihre Größe nennen und als abgespielt gekennzeichnet sind (`Replayed`);
  beides reist mit den Bytes, nicht als Ereignis daneben, denn nur so stimmt
  die Reihenfolge. Das Terminal nimmt vor jedem Stück dessen Größe an und erst
  nach dem letzten die seines Panes; bis dahin meldet es keine. Dann sagt der
  Client, dass er das Abgespielte verarbeitet hat, samt der Größe seines Panes
  (`PtyReplayed`, ohne Größe, solange das Pane nicht zu sehen ist): eine
  eigene Meldung, denn eine Quittung (`PtyAck`) ist nur Kredit und darf früher
  kommen, etwa in einem verborgenen Fenster. Ein Programm,
  das im normalen Bildschirm mit Cursorsprüngen neu zeichnet, stünde sonst
  nach einem anderen Umbruch mehrfach da.
- **Beim Abspielen antwortet das Terminal nicht.** Was ein Programm damals
  fragte (Cursorposition, Terminalart), ist beantwortet; eine zweite Antwort
  käme als Eingabe in der Shell an. Was der Nutzer währenddessen tippt, geht
  ebenso nirgends hin.
- **Der Alt-Screen wird nicht behalten.** Was ein Vollbildprogramm gezeichnet
  hat, galt der alten Größe, und ein Terminal führt davon auch keinen
  Verlauf. Ein andockender Client wird nur in den Alt-Screen gesetzt.
- **Nach jedem Andocken bittet der Host das Vordergrundprogramm, neu zu
  zeichnen**, nicht nur im Alt-Screen (`ask_for_redraw`: unter Unix
  `SIGWINCH` an die Vordergrund-Prozessgruppe, unter Windows eine Größe hin
  und zurück – eine gleich gebliebene Größe allein meldet kein System). Das
  geschieht mit `PtyReplayed`, in der Größe, die es nennt. Wurde nichts
  abgespielt, gibt es nichts abzuwarten.
- **Wie eine Sitzung steht, hört jedes Fenster, das ihr folgt, ganz.** Ein
  Fenster folgt einer Sitzung, sobald es sie startet, andockt oder mitliest,
  und ausdrücklich mit `PtyFollow` – so ein Pane, das auf eine anderswo
  gezeigte Shell wartet: Erst hört es zu, dann folgt es, und die Antwort ist
  der Stand von jetzt. Nach jeder Änderung bekommt jedes folgende Fenster
  seinen Stand (`PtySessionState` mit `SessionView`, in der App
  `pty-session-state`): wer zeigt (es selbst, ein anderer mit Namen und ob er
  die Seite des Besitzers ist, niemand – und ob es das Fenster ist, dem sie
  genommen wurde), wer mitliest (nur dem Zeigenden), ob es am Mitlesen
  gehindert wurde und ob sie endete. Jeder Stand trägt eine Version, die über
  alle Sitzungen eines Hosts wächst und mit der Zeit seines Starts beginnt,
  also auch über einen Neustart. Gesendet wird unter der Sperre der Sitzung,
  in der Reihenfolge der Versionen. Ein Fenster nimmt nur einen Stand, der
  später ist als alles, was es kennt; der letzte ist richtig, was immer
  davor verloren ging, doppelt oder spät kam. Andocken antwortet mit der
  Version, die es schuf (`SessionInfo.version`): Was ein Fenster hört,
  während sein Andocken unterwegs ist, nimmt es erst danach und nur, wenn es
  später ist – außer dem Ende, das gilt sofort (`core/terminal/pty.ts`).
  Ebenso übergeht die App einen Verlust, solange die Anfrage eines Fensters
  für diese Sitzung unterwegs ist (`TerminalRoutes::lost_to_another`). Ein
  Fenster folgt nicht mehr, wenn sein Pane schließt (`PaneClosed`) oder sein
  Fenster bzw. Client geht. Die Folgen prüft ein Test, der jede kurze Folge
  von Andocken, Mitlesen, Aufhören, Stoppen, Folgen, Schließen, Abhängen,
  Gehen und Ende und lange zufällige gegen ein eigenes Modell spielt
  (`shared_session.rs`, `sequences`).
- **Einer zeigt, andere lesen mit.** Dockt ein zweiter an, endet der Strom
  des ersten, und sein Stand sagt, wer die Sitzung nun zeigt.
  Mit `PtyWatch` liest ein Fenster danach mit: Es bekommt den Behalt mit
  seinen Größen, dann die Ausgabe und jede neue Größe (`PtyWatchedResized`),
  in der App als Chunk ohne Ausgabe auf demselben Kanal. Ein Mitleser tippt
  nichts, gibt keine Größe und keine Quittung für das Neuzeichnen
  (`PtyReplayed` gilt nur unter dem Strom, der zeigt – zwei Fenster einer App
  sind für den Host ein Client) und bekommt nicht, was Programme melden. Er
  hält die Shell nie auf: Wer zu weit zurückliegt, wird abgehängt
  (`PtyStreamEnded`, in der App `pty-watch-ended`) und liest von vorn mit.
  Wer zeigt, hört in seinem Stand, wer mitliest, auch gleich beim
  Andocken. Der Host führt das neben den Strömen: Ein abgehängter
  Mitleser zählt weiter, er liest ja gleich wieder mit. Er geht erst, wenn
  sein Fenster es sagt (`PtyUnwatch`, auch ohne offenen Strom), andockt, sein
  Pane oder Fenster schließt oder wenn der Zeigende das Mitlesen beendet
  (`PtyStopReadAlong`). Dann sagt jedem Mitleser sein Stand `stopped`, auch
  einem, der gerade abgehängt ist; danach endet sein Strom, und er liest
  nicht von selbst wieder mit. Will er es doch, hört er `ReadAlongStopped`:
  Der Host merkt sich die Gestoppten, solange dasselbe Fenster die Sitzung
  zeigt. Ein Fenster fragt `PtyWatch` und `PtyUnwatch`
  nacheinander, jedes erst, wenn das vorige beantwortet ist: So hört der
  Host sie in der Reihenfolge, in der das Fenster sie stellte. Ausgabe und
  neue Größe gehen unter der Sperre der Sitzung an die Mitleser, in der
  Reihenfolge, in der sie entstanden. Endet die Sitzung, sagt es sein Stand,
  auch wenn er gerade abgehängt ist: Er folgt ihr ja. Ein
  Mitleser, der wieder mitlesen will, leert sein Bild erst, wenn der neue
  Strom schreibt; scheitert es, bleibt stehen, was er zeigte. Endet die Verbindung, über die er mitliest, hört er das wie ein
  Terminal, das sie zeigt (`connectionLost` bzw. `hungUp`). `PaneClosed`
  eines Clients, der sie nur geliehen hat, hängt ihn ab, die Sitzung läuft
  weiter und gehört weiter ihrem Besitzer. Übernommen wird auch zwischen zwei Fenstern derselben App: Ein
  Fenster ist Client **und** Name; nur dasselbe Fenster dockt ohne
  Meldung erneut an (Neuladen). Darum hört ein Fenster `pty-exit` und
  `pty-session-state` nur für sich (`platform/pty.ts`); ein gewöhnliches
  `listen` hörte auch, was dem Fenster gesagt wird, das die Shell verlor.
- **Wer eine Sitzung beendet, sagt es den anderen.** Beendet ein Client eine
  Sitzung (`PtyKill`), hört nur sein Fenster, das sie zeigt, nichts: Jedes
  andere, das ihr folgt, bekommt als letzten Stand ihr Ende mit dem Grund
  (`ExitReason`: beendet mit Code, von einem anderen beendet, PTY kaputt). Getipptes,
  Größe und Quittungen wirken nur für den Client, der die Sitzung gerade
  zeigt; eine Anfrage, die eine Übernahme kreuzt, scheitert mit
  `attachedElsewhere` und ändert nichts.
- **Eine Sperre je Sitzung.** Was ausgegeben wurde, wer sie zeigt, wem sie
  gehört, wem sie genommen wurde und wer ihr folgt, liegt unter einer Sperre
  (`SharedSession`): Andocken, Abhängen und Beenden entscheiden in einem
  Schritt, zwei gleichzeitige Andockvorgänge lassen die Sitzung nie einem
  gehören und beim anderen hängen. Reihenfolge: erst die Tabelle aller
  Sitzungen, dann die einer Sitzung, nie umgekehrt; unter der Tabelle
  geschieht nichts, was blockieren kann. Starten und Andocken prüfen unter
  der Tabelle, ob ihr Client noch da ist: ein gerade gegangener bekommt keine
  Sitzung mehr.
- **Senden blockiert nie.** Jeder Client hat einen Schreib-Thread, der Rest
  des Hosts reiht nur ein. Ein Client, der langsam liest (eine stockende
  Verbindung), hält weder die Leser seiner Sitzungen noch die Anfragen eines
  anderen Clients auf; die Flusskontrolle begrenzt, was sich ansammelt.
  Der Programm-Status läuft außerhalb davon (unten).
- **Weitergegeben wird nur zwischen der Seite, der eine Sitzung gehört, und
  einem, der sie leiht.** Die Seite des Besitzers ist bei einer Sitzung
  eines Fensters jedes Fenster dieser App, bei einer von einem anderen
  Rechner geöffneten jedes Fenster dieses Rechners. Solange einer sie leiht,
  nimmt nur diese Seite sie ihm ab; jeder andere bekommt `borrowed` und
  kann mitlesen. Eine Kette A → B → C gibt es nicht: Sie machte offen, wer
  auf die Sitzung wartet.
- **Wer eine Sitzung verlor, bekommt sie zurück, wenn der Übernehmer sie
  loslässt.** Der Host merkt sich an der Sitzung das Fenster, dem sie
  genommen wurde – wegen der Regel davor immer eines der Seite des
  Besitzers. Hängt der Übernehmer ab (`PaneClosed`), schließt sein Fenster
  oder verschwindet seine Verbindung, sagt der Stand jenes Fensters, dass
  niemand sie zeigt und sie seine ist (`Shown::Nobody { yours: true }`).
  Das bleibt so, bis jemand sie wieder zeigt: Auch ein Fenster, das erst
  danach folgt, hört es. Vergessen wird es, sobald die Seite des Besitzers
  sie zeigt, jenes Pane schließt oder sein Client geht.
- **Der Host kennt zu jeder Sitzung ihren Platz** (`SessionPlacement`):
  Workspace und Tab mit Id, Name und Reihenfolge, die Lage des Panes im Tab
  (der Weg durch die Splits, je Teilung Richtung, Verhältnis und Seite), Titel
  und Verzeichnis. Den Platz sagt der Besitzer, auch
  während ein anderer Rechner sie zeigt; wer sie nur leiht, sagt keinen. Bei
  einer von außen geöffneten Sitzung sind es nur Titel und Verzeichnis. Zu jedem Client kennt
  er einen Namen (aus seinem Hello, der Rechnername). Beides sind Worte des
  Clients, die der Host nur aufhebt und mit `ListSessions` und `GetSession`
  weitergibt, zusammen mit `Attached` (`nowhere`, `thisClient`, `otherClient`
  samt Name und ob er der Besitzer ist). Daran findet ein anderes Cogno eine Shell und ordnet sie wie das
  Cogno, dem sie gehört. Geordnet und zusammengefasst wird nach Ids, nie nach
  Namen.
- **Wer die Sitzungen gelesen hat, hört, wenn sie sich ändern**
  (`Event::SessionsChanged`, ohne Inhalt): eine Sitzung begann oder endete,
  sie wird anderswo gezeigt, ihr Platz änderte sich. Der Host sagt es einem
  Client nach jedem `ListSessions` höchstens einmal; erst wenn der wieder
  gelesen hat, sagt er es wieder. So staut sich nichts, wie schnell sich auch
  ein Titel ändert, und wer nie gelesen hat, hört nichts.
- **Eine Sitzung endet mit ihrem Besitzer** (oben). Schließt das Fenster, dem
  sie gehört, oder endet die App, endet die Sitzung, auch wenn ein anderer
  Rechner sie gerade zeigt; dessen Stand sagt ihr Ende. Ebenso beendet ein
  geschlossener Tab seine Shell in jedem Fall (`PaneClosed`: nicht, wenn ein
  anderes Fenster dieser App sie übernommen hat). Geht ein Rechner, der sie
  geliehen hat, bekommt ihr Besitzer sie zurück. Das Aufräumen eines
  gegangenen Clients läuft auch nach einer Panik seines Threads (ein
  Drop-Wächter).
- **Der Handshake der Shell-Integration wird eigens behalten.** Er kommt
  einmal, beim Start der Shell, und ohne ihn kennt ein Client weder Shell noch
  Fähigkeiten. Ist er aus dem Behalt gefallen, steht er beim Abspielen vorn.
  Das ist die eine Stelle, an der der Host eine Cogno-Sequenz kennt; ihren
  Inhalt liest er nicht.

Bekannte Grenzen: Programme, die ohne Alt-Screen über mehrere Zeilen
zeichnen, sehen nach dem Andocken kurz unordentlich aus, bis sie neu malen;
unter Windows liefert ConPTY sein eigenes, für die alte Breite umbrochenes
Abbild, sodass älterer Verlauf nach einem Breitenwechsel weniger gut passt.

**Wie man den Host erreicht.**

- **Auf diesem Rechner: TCP auf der Loopback-Schnittstelle, mit Token.** Die
  App öffnet beim Start einen Port auf Loopback und schreibt ihn mit einem
  frischen Geheimnis nach `~/.cogno/host.json`; jede Verbindung beginnt mit
  diesem Token. Die Datei darf nur ihr Eigentümer lesen (Unix `0600`; unter
  Windows eine eigene Zugriffsliste ohne Vererbung, weil ein Profil anderen
  Lesezugriff vererben kann). So kommen die App selbst und die Prozesse
  herein, die ihr etwas zu sagen haben: `cogno action run` und
  Askpass-Helfer (2.1).
- **Von einem gekoppelten Rechner: iroh und die App** (2.7.3). Zwei
  gekoppelte Rechner verbinden sich über QUIC (iroh). Die App nimmt an: Sie
  prüft die ID des Partners gegen ihre Liste gekoppelter Rechner, öffnet den
  Strom (der Host spricht zuerst) und gibt ihn dem Host als Client eines
  anderen Rechners. Dafür bindet sie einen UDP-Port, nur solange das
  Remote-Feature an ist und ein Rechner gekoppelt oder „Koppeln" offen ist
  (2.7.3). iroh hängt an `cogno-pairing` und am App-Crate, nie an
  `cogno-host`.
- **Der Starter.** `~/.cogno/bin/cogno` ist eine kleine Datei, die die App
  beim Start in ihr Cogno-Home legt und die auf ihr Binary zeigt: Wer Cogno aufruft, tut es darüber, unabhängig vom Installationsort.
- **Das ConPTY unter Windows.** Cogno liefert Microsofts ConPTY mit
  (`conpty.dll` und den Konsolen-Host `OpenConsole.exe`, Paket
  `Microsoft.Windows.Console.ConPTY`, MIT) und startet seine Shells darin,
  nicht in dem des Systems. Das des Systems beantwortet die Frage eines
  Programms nach den Geräteattributen selbst und verschluckt, was das Terminal
  auf andere Fragen antwortet: Ein Programm, das fragt, was das Terminal kann,
  erfährt es nie. Version und Prüfsummen stehen in
  `src-tauri/conpty-pin.json`; `scripts/conpty.mjs fetch` holt die zwei
  Dateien vor jedem Build von nuget.org und nimmt sie nur mit diesen
  Prüfsummen und Microsofts gültiger Signatur. Sie liegen als Ressource im
  Ordner `conpty` neben der Exe. Der Host lädt die Bibliothek vor dem ersten
  PTY mit vollem Pfad (`shipped_conpty.rs`); `portable-pty` findet sie dann
  beim Namen. Fehlt eine der beiden Dateien, laufen die Shells im ConPTY des
  Systems, und das Log sagt es – die Bibliothek allein fiele still dorthin
  zurück. Wer das ConPTY mitliefert, liefert auch dessen Fehlerbehebungen:
  Ein Release mit einer als verwundbar, abgekündigt oder zurückgezogen
  gemeldeten Version bricht ab (`scripts/conpty.mjs audit`), und ein
  wöchentlicher Lauf (`.github/workflows/conpty.yml`) legt ein Issue an,
  sobald es eine neuere stabile Version gibt. Eine neue Version wird nie von
  selbst genommen: Sie ändert, was jedes Terminal unter Windows sieht.

**Kein Client füllt den Speicher des Hosts.** Ausgabe wartet auf die
Bestätigungen des Clients, Antworten und Ereignisse auf nichts: Was auf einen
Client wartet, ist darum in der Summe begrenzt, und wer so weit zurückliegt,
wird nicht mehr bedient. Ebenso begrenzt ist, was getippt auf eine Shell
wartet, die nicht liest, und wie viele länger laufende Anfragen eines Clients
zugleich beantwortet werden; weitere warten, statt je einen Thread zu
bekommen (`server.rs`, `ShellInput`).

**Zwei Arten von Clients.** Der Host weiß von jeder Verbindung, woher sie
kommt: von diesem Rechner (über Loopback) oder von einem gekoppelten (von der
App hereingereicht, mit der ID, die iroh bewiesen hat; nichts, was der andere
sagt, ändert sie). Was nur dieser Rechner darf - Shells mit eigenem Programm
starten, Profile anbieten, Skripte der Shell-Integration ablegen, Prompts
übernehmen, den Status teilen und Fragen stellen -, nimmt der Host von keinem
anderen an (`Request::only_from_this_machine`).

**Was ein gekoppelter Rechner darf.** Alles Übrige: jede Sitzung dieses
Rechners sehen (mit ihrem Profil, also auch dessen Umgebung), sie leihen,
hineintippen, ihre Prozesse ansehen und beenden und sie selbst beenden -
auch ohne angedockt zu sein. Das ist keine Lücke, sondern die Kopplung: Wer
in einer Shell dieses Rechners tippen darf, kann dort ohnehin alles, was
dessen Nutzer kann. Eine feinere Grenze zwischen einzelnen Anfragen gäbe nur
den Anschein von Schutz. Die Grenze ist das Koppeln selbst (2.7.3) und was
oben nur dieser Rechner darf.

**Läufe und Dateien.** Was ein Feature im Kontext einer Sitzung startet oder
liest (`boundSession.run`, `.fs`, 2.2), ist eine Anfrage an den Host dieser
Sitzung, auf diesem Rechner wie auf einem anderen. Einen Weg daran vorbei
gibt es nicht: kein Tauri-Kommando startet selbst einen Prozess für eine
Sitzung, und das Dateisystem-Plugin liest nur noch Cognos eigene Dateien
(Config, Cache).

- **`Run`** startet einen Prozess ohne Terminal: Programm, Argumente, Ordner,
  optional `stdin`, das Leerlauf-Timeout und eine Obergrenze für die Ausgabe.
  Der Host antwortet einmal, mit Ausgabe, Fehlerausgabe und Exit-Code, wenn
  der Prozess endete. Gestreamt wird nicht.
- **Dateien:** eine Textdatei lesen, einen Ordner auflisten: die Einträge,
  deren Name das Getippte enthält, auf Wunsch nur Ordner oder nur Dateien,
  und höchstens so viele, wie in eine
  Antwort passen. **Beobachten** ist ein Abo: Der Client nennt Pfad und
  Strom, der Host meldet unter dem Strom, dass sich darunter etwas geändert
  hat, bis der Client abbestellt oder geht. Schließt ein Fenster, bestellt
  die App seine Abos ab. Entprellt wird im Host, und
  `*.lock` zählt dort nicht: Über die Leitung geht ein Ereignis je Schub.
- **Jede dieser Anfragen nennt eine Sitzung**, die auf dem Host läuft; ohne
  sie lehnt er ab. Wer in einer Shell tippen darf, kann dort ohnehin alles,
  aber ein gekoppelter Rechner soll auf einem Host ohne Shell für ihn nichts
  starten können: Dafür bleibt `StartShell` mit seinem Angebot der eine
  Eingang. Angedockt sein muss der Client nicht (oben). Dass ein Pane, das
  nur mitliest, nichts startet, entscheidet das Frontend, wie beim Tippen.
- **Die Grenze steht in der Anfrage.** Ausgabe und Dateiinhalt schneidet der
  Host an der genannten Obergrenze ab und sagt in der Antwort, dass er es
  tat. Eine Antwort ist ein Frame und hält, solange sie unterwegs ist, auf
  derselben Verbindung die Ausgabe der Terminals auf; nichts, was der Client
  ohnehin wegwürfe, geht deshalb über die Leitung. Eine abgeschnittene
  Ausgabe, deren Grenze der Aufrufer nicht selbst nannte, zeigt das
  Git-Feature als Fehler, nie als das Ganze.
- **Ein Host, der nicht antwortet, ist kein Exit-Code.** Lässt sich das
  Programm nicht starten, ist der Lauf gescheitert; ist die Sitzung oder die
  Verbindung weg, lehnt `run` ab (`unreachable`). Sonst hielte das
  Git-Feature git dort für nicht installiert.
- **Pfade gehören dem Host.** Der Client schickt sie, wie der Shell-Kontext
  der Sitzung sie schreibt (der Pfadadapter rechnet rein, ohne Zugriff), und
  öffnet nie einen davon bei sich.
- **Die Umgebung eines Laufs macht der Host** seines Rechners
  (`Host::command_of`): den Login-PATH, `GIT_OPTIONAL_LOCKS=0`,
  `GIT_TERMINAL_PROMPT=0`, die Helfer für Fragen (2.1) und wo git die
  Anmeldungen dieses Rechners findet. Letzteres gibt die App ihrem Host
  einmal mit, wenn sie ihn öffnet (`RunEnvironment`); es hängt nur an Cognos
  Home und dem Binary. Ein Client bringt keine Umgebung mit.
- **Ein Lauf hält keine andere Anfrage auf.** Er kann Minuten dauern (ein
  Fetch), und viele laufen zugleich: Der Host beantwortet `Run` auf einem
  eigenen Thread und später, unter der Id der Anfrage (`Host::run`), wie
  eine Frage. Das Leerlauf-Timeout pausiert, solange eine Frage der
  Prompt-Sitzung des Laufs offen ist; das weiß der Host selbst (`Relay`).
- **Was der Prozess fragt** (2.1): Für den Lauf eines Fensters dieses
  Rechners setzt der Host Prompt-Sitzung und Token des Aufrufers
  (`COGNO_RUN_SESSION`, `COGNO_RUN_TOKEN`) und Askpass; die Fragen gehen wie
  bisher an die App, die die Prompts dieser Sitzung angemeldet hat
  (`OwnPrompts`). Im Lauf eines gekoppelten Rechners setzt er stattdessen
  nur das Terminal der Sitzung (`COGNO_RUN_TERMINAL`): gits
  Credential-Helper fragt damit die App *dieses* Rechners, und die
  antwortet aus ihren Anmeldungen, wie für git in einem Terminal
  (`TerminalOwner`). Was die Umgebung der App an Askpass mitbringt, nimmt er
  heraus. Alles andere bleibt ohne Antwort, und git oder ssh
  scheitert sauber. Das Git-Feature zeigt in einer solchen Sitzung statt der
  Anmeldung im Browser, auf welchem Rechner man sich anmeldet, und sagt es
  nach einem gescheiterten Fetch, Pull oder Push; gits Meldung liest es
  dafür nicht. Wer auf dem Remote nicht angemeldet ist, meldet sich
  dort an. Fragen ins Fenster des anderen Rechners zu reichen (Passphrase,
  getippte Zugangsdaten) ist der nächste Ausbau.

**Wem eine Sitzung gehört** (`SessionOwner`). Entweder einem Fenster dieses
Rechners oder einem gepaarten Rechner, der sie hier öffnete. Alle anderen
**leihen**: Sie docken an, tippen, hängen ab und können sie auf Wunsch des
Nutzers beenden. Wer andockt, wird Besitzer nur unter den Fenstern dieses
Rechners; eine von außen geöffnete Sitzung behält ihren Besitzer.

**Ein anderer Rechner öffnet eine Shell nur nach Profilen dieses Rechners.**
Die App bietet dem Host ihre Profile an (`OfferProfiles`), solange das
Remote-Feature es erlaubt (`feature.remote.new_shells`; das Feature sagt es
Core über `RemoteShellsPort.offerNewShells`, `ProfileOffer` kennt den
Schlüssel nicht); sonst keine, und ohne Angebot scheitert jeder
Start mit `newShellsOff`. Ein gekoppelter Rechner hört die Namen, wenn er
sich verbindet und sooft sie sich ändern (`ProfilesOffered`), und startet
eines (`StartShell`: Name, Ordner). Programm,
Argumente und Umgebung stehen im Profil; Terminal-Id und Sitzungsgeheimnis
macht der Host. Das Angebot gilt, solange die App verbunden ist, die es
machte. Was git in einer solchen Shell fragt (`TerminalOwner`), geht an diese
App: an den Cogno des Rechners, auf dem git läuft.

**Wer öffnet, beendet.** Die Sitzung eines Fensters endet mit ihm. Die eines
anderen Rechners endet, wenn er ihr Pane schließt und niemand anderes sie
zeigt, wenn die Kopplung endet oder die App hier endet. Trennt er, bricht die
Verbindung ab oder schließt er sein Fenster oder Cogno, läuft sie weiter, und
er findet sie wieder. Schließt ein Pane eine geliehene Sitzung, wird sie nur
losgelassen. Der Client sagt in beiden Fällen dasselbe (`PaneClosed`); was
daraus folgt, entscheidet der Host.

**Umgekehrt genauso.** Die App weiß von jedem Ereignis, welcher Host es
schickt (`EventsOf`). Was der Host eines anderen Rechners über Terminals und
Ausgabeströme eines anderen Hosts meldet, nimmt sie nicht an - auch nicht,
wenn er eine Sitzung unter der Id eines Terminals eines anderen Hosts nennt:
Öffnen und Beenden rühren nur die Route des eigenen Hosts an
(`TerminalRoutes`) -, und Fragen
(`Event::Asked`) beantwortet sie nur dem Host dieses Rechners: Eine Anmeldung
verlässt ihn nicht, und `cogno action run` in einer geliehenen Shell löst hier
nichts aus (`Answer::Refused`).

**Lebenslauf.** Der Host beginnt und endet mit der App, und mit ihr enden
alle Shells. Die App läuft je Nutzer und Build einmal (Single-Instance), also
gibt es je `host.json` einen Host. Eine Datei, die ein abgestürztes Cogno
hinterließ, überschreibt der nächste Start; beim Beenden nimmt die App ihre
mit. Einen eigenen Prozess für den Host gibt es nicht: Shells, die das
Beenden von Cogno überleben, sind nicht geplant (8).

**Die Rahmung** (`wire.rs`) ist für jeden Client dieselbe:

- Der Host beginnt mit einer **Kennung** und einem `HostHello` (Bereich der
  Protokollversionen, die er spricht, und Betriebssystem). An der Kennung
  erkennt die Gegenseite den Host; sie antwortet mit ihrem `ClientHello`
  (ihr Bereich und ihr Name).
- **Versionsbereich:** Laptop und Büro-Rechner werden nie gleichzeitig
  aktualisiert. Jeder Build spricht `OLDEST_PROTOCOL_VERSION` bis
  `PROTOCOL_VERSION`; beide Seiten prüfen, ob sich die Bereiche treffen
  (`check_versions`), sonst nennt der Fehler, welche Seite zu alt ist
  (`thisCognoTooOld`, `hostTooOld`). Gesprochen wird die neueste gemeinsame
  Version. Eine neue Version ergänzt das Protokoll und wird nur genutzt, wo
  beide Seiten sie kennen; `OLDEST_PROTOCOL_VERSION` steigt nur, wenn sie
  aufgibt, was ältere brauchen.
- **Wer an einer Shell ist** (`OtherCogno`), sagt der Host mit dem Namen, den
  sich der Client gab, und der ID, unter der dessen Rechner gekoppelt ist;
  ohne ID ist es der Rechner des Hosts selbst. Der Name wechselt mit dem Netz.
  Die Oberfläche nennt den Rechner deshalb nach der ID so, wie der Nutzer ihn
  nennt (`PairingService.nameOfCogno`).
- **Was eine spätere Version ergänzt, kostet höchstens eine Anfrage, nie die
  Verbindung.** Anfragen, Antworten, Ereignisse und Fehlercodes sind getaggte
  Enums mit `#[serde(other)] Unknown`, ebenso `Attached` und `ExitReason`. Ein
  Frame wird erst als Hülle (`type`, `id`) gelesen: Passt der Inhalt nicht,
  antwortet der Host dieser einen Anfrage mit `invalidRequest`, eine
  unbekannte Art beantwortet er mit `unknownRequest`; beim Client wird eine
  unlesbare Antwort zum Fehler `unknown` dieser Anfrage und ein unlesbares
  Ereignis übersprungen. Nur was gar kein JSON ist, beendet die Verbindung.
  Die Leitungstypen stehen alle in `protocol.rs`, keine sind von den Modulen
  geliehen, die die Arbeit tun; ein Test hält das Format von Version 1 fest.
- Danach laufen in beide Richtungen **Frames** aus Länge, Art und Inhalt.
  Eine `Request` (mit ID) bekommt eine Antwort mit derselben ID; ein `Post`
  (Getipptes, Größe, Quittungen) bekommt keine. Ereignisse sind JSON;
  die Ausgabe einer Sitzung ist ein eigener, binärer Frame (Stream, Nummer,
  Bytes eines ganzen Lesevorgangs); ein abgespielter nennt zusätzlich seine
  Größe und ob er der letzte ist. Erst die App schneidet sie für die
  Webview in Stücke unter 1 KiB (`hosts/webview.rs`, die Begründung steht
  dort) und übersetzt deren Quittungen zurück in die Nummern des Hosts.
- **Endet der Strom eines Clients, ist dieser Client weg** — was er geliehen
  hatte, geht an sein Fenster zurück (oben). Ein
  Start oder Andocken eines Clients, das erst danach ankommt, scheitert mit
  `windowClosed`.

**Fehler tragen einen Code** (`HostError { code, message }` im Protokoll,
`CommandError { code, message }` für jeden Tauri-Befehl um Hosts und Shells,
`HostError` mit `HostErrorCode` in `platform/host-error.ts`). Code entscheidet
nur am Code; der Text ist für Menschen und wird nie verglichen. Die App
ergänzt eigene Codes (`connectionLost`, `notConnected`, `notPaired`, …).
Erwartbare Fehler einer kreuzenden Anfrage (`sessionNotFound`,
`attachedElsewhere`, `connectionLost` bei Quittung, Getipptem oder Größe)
meldet die PTY nicht als Störung.

Anfragen, die dauern können (`Request::may_block`), beantwortet der Host
auf einem eigenen Thread, damit Eingabe und Quittungen der übrigen Sitzungen
nicht warten.

**Die App als Client** (`hosts/`, `host_connection.rs`). Die Verbindungen
(`connections.rs`), die Tabelle Terminal → Host, Verbindung, Fenster und
Stream mit einem Wächter, der nach einer gescheiterten Anfrage den alten
Stand zurückstellt (`routes.rs`), und die Zustellung an die Webview
(`webview.rs`) sind getrennt; `mod.rs` ist die Fassade für die Befehle.

- **Verbinden.** `host_connect` wählt den gekoppelten Rechner an (2.7.3)
  und hält die Verbindung unter seiner ID; die Verbindung zum eigenen
  Host hält sie ebenso, für sich aufgebaut. Je Rechner entsteht eine
  Verbindung zur Zeit; einer, der nicht antwortet, hält weder die Terminals
  hier noch das Verbinden zu einem anderen auf. Bis der Host sich
  vorgestellt hat, kann der Nutzer aufgeben (`host_disconnect` während des
  Verbindens). Zum Stand einer Verbindung gehört ihr **Weg** (`Way`): direkt
  von Rechner zu Rechner oder über das Relay. iroh meldet ihn laufend - eine
  Verbindung beginnt meist über das Relay und wechselt, sobald die Rechner
  einander direkt erreichen -, die App führt ihn im Stand mit, und das Panel
  zeigt ihn. Nur für die Verbindung, die dieser Rechner aufgebaut hat.
- **Routen.** Jedes Terminal der App steht in der Tabelle mit der Verbindung,
  über die es kam; jede Anfrage mit Terminal-ID geht über genau diese, ohne
  dass das Frontend den Host nennt, und jede Nachricht an das richtige
  Fenster (2.6). Ist diese Verbindung weg, geht die Anfrage nirgends hin –
  sie baut keine neue auf. Getipptes, Größenänderungen und Quittungen werden
  gesendet, ohne auf die Antwort zu warten. Eine Verbindung schreibt über
  einen eigenen Thread, kein Befehl blockiert auf einer stockenden
  Verbindung.
- **Auflegen** (`HostConnection::hang_up`) beendet die Verbindung sofort,
  auch wenn eine Anfrage sie noch hält, und lässt alles scheitern, was auf
  eine Antwort wartet. Ihre Terminals enden mit `hungUp`. Bricht die
  Verbindung dagegen von selbst ab, enden sie mit `connectionLost`.
- **Der Verbindungsstand gehört der App**, wie die Verbindung selbst: je
  gekoppeltem Rechner `connecting` oder `connected`, ohne Eintrag nicht
  verbunden. Ein gescheiterter Verbindungsaufbau und eine abgebrochene
  Verbindung hinterlassen den Rechner nicht verbunden; warum, erfährt nur,
  wer verbinden wollte (als Fehler von `host_connect`), und die Terminals
  der Verbindung enden mit `connectionLost`. Die Fenster erfragen den Stand
  (`host_connections`) und hören von jeder Änderung
  (`host-connections-changed`); keins führt einen eigenen, und keins meldet
  einen Abbruch eigens. So zeigen alle
  Fenster dasselbe, gleich welches verbunden oder aufgelegt hat.
- **Wer nicht antwortet, hält nur sich auf.** Den Programm-Status
  (`program_statuses`) erfragt die App bei allen Hosts zugleich und wartet
  je Host höchstens zwei Sekunden.
- `pty_spawn` startet nur auf dem Host dieses Rechners. Auf einem anderen
  startet `host_start_shell` nach einem seiner Profile; an die Shell wird
  danach wie an jede dort angedockt (`pty_attach`).

Eins gibt die App dem Host mit, weil er es nicht kennen soll:

- **Das Fenster einer Sitzung.** Für den Host ist es ein Name ohne
  Bedeutung; die App nennt das Fenster, das sie startete oder andockte. Es
  steht an der Sitzung selbst, damit Spawn und Aufräumen eines Fensters
  unter einem Lock entscheiden (2.6, Entscheidung 3 und 4). `WindowClosed`
  beendet alle Sitzungen eines Fensters. Der Name gilt je Client: zwei Apps, deren Fenster beide `main`
  heißen, sind zwei Besitzer.

**Weitergabe.** Was ein Prozess eines Rechners einem Cogno zu sagen hat,
gibt der Host dieses Rechners weiter (`relay.rs`). Ein Prozess, der nur eine
Sache zu sagen hat, spricht ihn kurz an (`once::post`, `once::ask`) - den
Host, den `COGNO_HOST` nennt (jede Shell bekommt es nach der Umgebung ihres
Profils), sonst den seines Builds. Läuft Cogno nicht, gibt es niemanden, dem
er etwas sagen könnte:

- **Programm-Status** (OSC 7501, Program Status Protocol 0.4,
  <https://www.superlogical.com/rex/docs/build/program-status>; `program_status.rs`): Ein Programm sagt im Strom seines Terminals, was es
  tut. Die Sitzung liest die Sequenz dort, wo sie auch Modi und Handshake
  liest, und führt die **Records** des Terminals: je `id` (ohne: die Wurzel)
  `state` (`idle`, `working`, `done`, `blocked`, `error`), bei `blocked` die
  Art (`permission`, `question`, `auth`), `progress`, `app`, `title`, `msg`.
  Ein Report ersetzt seinen Record ganz, `state=clear` nimmt ihn und alles
  darunter weg. Grammatik, Grenzen und Verwerfen folgen der Spec: Ein Report
  mit unbekanntem `state`, über einer Grenze oder mit Steuerzeichen im Text
  gilt als nicht gesendet. Der Host liest nicht mehr als das: Er weiß nichts
  von Agenten.
- **Die Abfrage beantwortet der Host** (`OSC 7501 ; ?`), nicht ein Client:
  Er schreibt die Antwort der Shell, einmal, gleich wie viele Clients die
  Sitzung zeigen, auch wenn keiner sie zeigt. Die Sequenz selbst bleibt im
  Strom; ein Terminal im Fenster überliest sie.
- **Der Stand geht an alle, die ihn sehen dürfen** (`Event::ProgramStatus`:
  Terminal und alle seine Records): bei jeder Änderung an den Client, der
  die Sitzung zeigt, und an jeden, der **folgt** (`FollowStatus`,
  `followers.rs`). Wer zu folgen beginnt oder andockt, bekommt den Stand,
  wie er ist, als nachgespielt gekennzeichnet (`replayed`): Er ändert, was
  gezeigt wird, benachrichtigt aber niemanden. Ein Fenster, das neu
  beginnt, fragt ihn ab (`Statuses`), auch für die Sitzungen, die es schon
  zeigt: Deren Stand kam, bevor es zuhörte. Auf das Nachspielen der Ausgabe
  wartet der Status nicht: Er ersetzt nur, was bekannt war. Es gibt nichts zu behalten außer dem
  Stand selbst.
- **Wer in ein Terminal schreibt, kann melden, so oft er will.** Ausgabe
  wartet auf Quittungen, der Status nicht. Deshalb erzählt der Host je
  gelesenem Stück Ausgabe höchstens einmal, und für einen Client, der
  langsam liest, wartet je Terminal nur der neueste Stand (`server.rs`):
  Er verpasst, was inzwischen ersetzt wurde, und sonst nichts.
- **Ein anderer Rechner folgt nur, solange dieser es erlaubt**
  (`ShareStatus`, nur von diesem Rechner; sonst aus). Wer es setzt, ist ein
  Feature über `ProgramStatusPort.share`. Ist es aus, bekommt er nur den
  Stand der Sitzungen, die er zeigt. Jede Änderung sagt der Host den
  Folgenden (`StatusShared`).
- **Lebensdauer wie in der Spec, ohne Herzschlag.** Für Sitzungen mit
  Records prüft der Host alle drei Sekunden, ob die Shell wieder im
  Vordergrund ist (Unix: ihre eigene Prozessgruppe; Windows: nichts läuft
  unter ihr). Dann ist das Programm fort: `working`, `blocked` und `idle`
  fallen weg, `done` und `error` bleiben, bis ein Programm wieder meldet
  oder die Sitzung endet, und der Stand sagt, dass niemand mehr läuft
  (`running: false`). Unter Unix nur, wenn bei einem Report ein anderes
  Programm vorn war: Ein Programm an Stelle der Shell (`exec`) endet mit der
  Sitzung. OSC 133 liest der Host dafür nicht. Ein Reset des Terminals
  (`RIS`) nimmt alle Records weg.
- **Kein Weg neben dem Terminal.** Ein Programm, das nicht im Terminal
  meldet, hat keinen Status.
- **Fragen mit Antwort** (`Request::Ask`, `Event::Asked`, `Request::Answer`):
  Der Host liest nur den Empfänger (`Addressee`): `Terminal` geht an den
  Client, der das Terminal zeigt, `TerminalOwner` an den, dem die Sitzung
  des Terminals gehört (der sie gestartet hat: der Cogno dieses Rechners,
  wer auch immer sie zeigt), `PromptSession` an den, der die
  Prompt-Sitzung angemeldet hat (`OwnPrompts`), `ThisMachine` an den Cogno
  dieses Rechners: den Client von hier, der sich als Cogno vorstellt
  (`ClientHello`), nicht als einer, der nur fragt. Frage und Antwort reicht er
  als Text durch, ohne sie zu lesen: Er weiß nichts von Aktionen oder
  Prompts. Nimmt sie niemand, kommt sofort `noAddressee`;
  geht der Gefragte, bekommt der Fragende `noAnswer`. Nur der Gefragte kann
  antworten. Wer kurz fragt (`once::ask`), unterscheidet „nicht gefragt"
  (`Unreached`) von „keine Antwort" (`Unanswered`): `cogno action run`
  weicht nur im ersten Fall auf den Single-Instance-Weg aus, die Aktion kann
  sonst schon gelaufen sein. Verbietet das System die Verbindung (die Sandbox
  eines Coding-Agents tut das), läuft Cogno womöglich: Dann scheitert der
  Befehl, nennt die Sandbox und startet nichts.

Das Format der Fragen und Antworten gehört der App (`relayed.rs`: `RunAction`,
`Prompt`, `Credential` und ihre Antworten), auf beiden Seiten: der Kommandozeile, die
fragt, und der App, die antwortet. `hosts/questions.rs` beantwortet sie, auch
eine unbekannte (`Answer::Unknown`), damit niemand vergeblich wartet. Der
Programm-Status geht als eigene Nachricht (`program_status.rs`), die ihren
Host nennt, an das Fenster mit dem Pane ihres Terminals: das es zeigt, oder
das, dem ein anderes Cogno es abnahm, bis das Pane geschlossen wird
(`TerminalRoutes`); hat keines ein Pane davon, an keines. Den eines anderen
Rechners hören alle Fenster, denn jedes zeigt dessen Agenten, und nur das
zuletzt fokussierte benachrichtigt (für die anderen ist er `quiet`, wie ein
nachgespielter). Ein neues Fenster holt den
Stand nur für sich (`Statuses`, `host_program_statuses`), nach denselben
Regeln. Den eines anderen Rechners reicht Core (`ProgramStatusAdapterService`)
erst weiter, wenn der Rechner die Shell als seine genannt hat
(`RemoteTerminals`), und bis sie endet (`ended$`): Kein Rechner verändert die
Karten eines anderen. Ihre
Form prüfen App und Plattform an derselben Datei
(`program-status.contract.json`).

#### 2.7.2 Hosts im Frontend

**Eine Sitzung läuft auf einem Host.** Das ist dieser Rechner oder ein
Remote. Den Host nennt das **Pane** (`Pane.host`, mit dem Layout
gespeichert), nicht das Shell-Profil: Ein anderer Rechner wird ferngesteuert
— Cogno zeigt Shells, die dort laufen; auch eine neue startet der Host dort,
nach seinem Profil (`RemoteShellStarter`). Ein solches Pane kommt aus dem
Remote-Panel (unten) oder vom Teilen eines solchen. Bekommt ein Pane eine neue
Terminal-ID (ein kopierter Workspace, eine doppelte ID), zeigt es nicht mehr
die Shell, mit der es gespeichert wurde: es startet eine neue auf diesem
Rechner und verliert Host und Verzeichnis des anderen (`asNewLocalPane`).

Die Zuständigkeiten:

- **`platform/hosts.ts`:** verbinden, auflegen, Sitzungen eines Hosts
  auflisten, eine erfragen und beenden, Profile anbieten, die eines Hosts auflisten und
  danach eine Shell starten, den Programm-Status teilen,
  Shell-Integration ablegen, den Verbindungsstand erfragen und von seinen
  Änderungen hören. **`platform/pairing.ts`:** was 2.7.3 beschreibt.
- **Workbench (`core/workbench/hosts/`):** Alles zu Hosts, dem dieses
  Rechners wie den entfernten. `RemoteHostsService` verbindet, wenn der
  Nutzer es verlangt oder ein Pane den Host braucht, und gibt den Stand je
  Host weiter (`connections$`), wie die App ihn führt (2.7.1): Er liest ihn
  neu, wenn die App eine Änderung meldet, und merkt sich selbst nichts. Ein Fehlschlag trägt seinen Code
  (`ConnectFailure`); ob ein neuer Versuch etwas ändern kann, sagt
  `isWorthRetrying` (nicht bei `notPaired`: da hilft nur neu koppeln; nach
  einem Versionskonflikt hilft er, sobald das ältere Cogno aktualisiert
  ist). `RemoteTerminals` führt die Shells jedes verbundenen Rechners: gelesen
  nach dem Verbinden und nach jedem `SessionsChanged`, frühestens eine halbe
  Sekunde nach dem letzten Lesen, und vergessen, wenn die Verbindung endet. Es
  ist die eine Quelle für alles, was Core von entfernten Terminals weiß, die
  hier nicht offen sind, auch dafür, wann eine Shell dort endete (`ended$`:
  ihr Rechner nennt sie nicht mehr oder ist nicht mehr verbunden; einer, der
  nicht antworten konnte, beendet keine). Indikator und Programm-Status
  enden daran, nach derselben Regel. `TerminalOpener` zeigt ein Terminal in diesem Fenster,
  wo immer es läuft: Es geht zu seinem Pane, holt es zurück oder öffnet einen
  Tab dafür. `RemoteShellsPort.show` und `TerminalNavigator.navigateToTerminal`
  benutzen es beide. So kommt ein Feature, das nur eine Terminal-Id kennt, auch
  zu einer Shell eines verbundenen Rechners, ohne vom Remote-Feature zu wissen.
  **Wo eine Shell läuft, sagt der Tab** (`MachineNames`): Ein Tab nennt rechts
  den Rechner jeder entfernten Shell, die er zeigt, ein Pane den seinen. Ein
  Rechner, auf dessen Shell ein Pane wartet, steht dort als fehlend, mit dem
  Grund, den auch das Pane nennt (`WaitingPanes`). Der linke Platz gehört dem
  Status. Der Name kommt aus dem Pairing, nie vom
  anderen Rechner selbst. `PairingService` führt, was vom Koppeln zu sehen ist, in
  beiden Richtungen: Auch was ein anderer Rechner fragt, der koppeln will,
  reicht er über `PairingPort` weiter (`requests$`). Den Nutzer fragt das
  Feature (`RemotePairingRequestPrompt`): Core kennt weder den Dialog noch
  seine Texte, das Feature nicht die Plattform.
- **Vertrag und Feature:** `RemoteShellsPort` (`core/api/`, Adapter in
  `core/workbench/api-adapters/`) gibt einem Feature die Remotes (die
  gekoppelten Rechner, 2.7.3) mit ihrem Verbindungsstand (bei einem
  Fehlschlag mit `worthRetrying`), Umbenennen und Entkoppeln, Verbinden und
  Auflegen, die Shells der verbundenen Remotes als Strom (`shells$`, geordnet
  wie dort), die Profile eines Remotes, und was mit einer Shell geht: hier
  zeigen (zum Pane gehen, zurückholen oder einen Tab öffnen), eine neue öffnen,
  beenden (die Ablehnung `newShellsOff` in Worte zu fassen, ist des
  Features). Die Shells, die ein anderer Rechner hier geöffnet hat, gibt
  `OpenedHerePort`: zeigen, beenden. Wer
  eine Shell zeigt, löst die App für das Fenster auf: Der Host kennt nur die
  App (`thisClient`), sie kennt ihre Fenster und sagt zu jeder Sitzung, ob
  das fragende sie zeigt (`shownInThisWindow`) - auch gleich nach dem
  Neuladen einer Webview, wenn dort nichts mehr davon weiß.
  `features/remote` ist das Panel dazu: je Remote seine Tabs nach Workspace,
  eine Zeile pro Tab, unter einem mit mehreren Shells auch diese. Von diesem Rechner steht dort nur,
  was ein anderer hier geöffnet hat: alles Übrige zeigen seine Tabs. Dazu „Koppeln" (`PairingPort`): die Rechner in der Nähe, anfragen,
  und die Prüfzahl bestätigen. Verbindung, Kopplung und Sitzungen bleiben
  Core — das Feature ist nur die Ansicht.
- **Session:** bekommt als Wert, wo ihre Shell läuft (`SessionBackend`: Host
  und dessen Betriebssystem). Daraus leiten sich Shell-Kontext,
  Pfadadapter und das ConPTY-Verhalten des Renderers ab — nicht aus dem
  Betriebssystem des Fensters. `OsPlatform` braucht die Sitzung nur noch für
  das, was das Fenster betrifft (welche Taste einen Link öffnet).

**Andocken.** Ob eine Shell läuft, entscheidet der Host, nie ein Stand im
Frontend: Eine Sitzung, die eine laufende Shell zeigen soll, fragt den
Host frisch nach genau ihr (`GetSession`: Profil und Token, oder
`sessionNotFound`) und dockt dann an. Verschwindet die Shell zwischen Frage
und Andocken, scheitert das Andocken mit `sessionNotFound`. Kein Cache, kein
Zeitfenster.

- Ein Pane, dessen Shell schon läuft, bekommt eine Sitzung, die **andockt
  statt startet** (`SessionHost.showRunning`): mit dem Token, mit dem die
  Shell gestartet wurde, ohne gespeicherten Scrollback (der Behalt des Hosts
  ist neuer) und mit dem Shell-Typ der laufenden Shell (`runningShell`). Hat
  der Host keinen Token zu ihr, gilt ihre Integration nicht als
  vertrauenswürdig und die Sitzung nimmt ein Geheimnis, das niemand
  zurücksenden kann. Das ist der dritte Weg neben Start und
  Wiederherstellung (2.5). Er gilt für die Shell eines anderen Rechners und
  auf diesem Rechner nach einem Neuladen der Webview: Das Fenster blieb, also
  laufen seine Shells noch.
- **Übernehmen ist Sache des Nutzers.** Zeigt ein anderes Cogno (oder ein
  anderes Fenster) die Shell, die ein Pane findet, nimmt das Pane sie nicht:
  seine Sitzung beginnt `takenOver` (`SessionHost.startShownElsewhere`) und
  sagt, wo sie gezeigt wird. Genommen wird sie, wenn der Nutzer es will:
  „Show it here" im Pane, oder „zeigen" im Remote-Panel, das den neuen Tab
  mit diesem Auftrag anlegt (`CreateTab.takeOver`; die Workbench merkt ihn vor,
  ehe das Pane entsteht: `PaneSessionManager.takeOverWhenOpened`). Das gilt beim
  Wiederherstellen eines Workspaces wie für ein Pane, dessen Start eine
  laufende Shell fand.
- **Beim Start der Webview** fragt die Workbench einmal, welche Shells auf
  diesem Rechner laufen (`ShellsFoundAtStart`), vor dem ersten Pane. Nach
  dem Start der App sind es keine; nach einem Neuladen der Webview die des
  Fensters. Das ist nur ein Hinweis, damit ein Pane mit laufender Shell
  nicht erst seinen Scrollback abspielt und dann startet; jede Shell wird
  einmal abgeholt. Stimmt der Hinweis nicht mehr, sagen es die Codes: Ein
  Start unter einer laufenden ID bekommt `shellAlreadyRuns`, ein Andocken an
  eine beendete `sessionNotFound`.
- **Eine laufende Shell wird nie für einen Start beendet.** Wollte ein Pane
  starten, weil Cogno die Shell unter seiner ID nicht kannte, lehnt der
  Host den Start ab (`Response::ShellAlreadyRuns`, im Webview der Code
  `shellAlreadyRuns`). Die Sitzung bleibt `starting` und nennt das als Fakt
  (`shellAlreadyRuns`); die Sitzungsfabrik fragt nach der Shell und dockt an
  – oder sagt, wo sie gezeigt wird. War die Shell, an die eine Sitzung
  andocken sollte, inzwischen beendet, nennt sie den Fakt `shellGone`: auf
  diesem Rechner startet die Fabrik eine neue, auf einem anderen sagt das
  Pane, dass sie fehlt.
- Ein Pane eines anderen Rechners dockt **nur** an: Es zeigt eine Shell, die
  dort läuft, und startet nie eine. Bis die Verbindung steht und der Rechner
  gesagt hat, dass die Shell läuft, hat es **keine Sitzung**; es wartet
  (`WaitingPanes`) und zeigt, wie weit das ist (`WaitingPaneComponent`:
  verbinden, nach der Shell fragen, Verbindung gescheitert, keine Antwort,
  Shell weg). Ein Retry gibt es nur, wo er etwas ändern kann. Verbindet der
  Nutzer den Rechner anderswo, fragt das wartende Pane von selbst. Wird es
  geschlossen, sagt es das dem Host dort (`PaneClosed`), und der entscheidet:
  Eine geliehene Shell wird losgelassen, eine von hier geöffnete endet
  (2.7.1). Eine neue Shell dort wird zuerst gestartet (`RemoteShellStarter`),
  und erst mit ihrer Id entsteht das Pane; beim Wiederherstellen startet es
  deshalb nie eine neue. Ein Split in einem solchen Pane startet auf demselben
  Rechner im selben Ordner - oder gar nicht, und der Nutzer hört warum; ein
  neuer Tab ist immer lokal. Was gekoppelte Rechner **hier** geöffnet haben,
  zeigt das Remote-Panel unter „Opened by <Rechner>" (`ShellsOpenedHere`), zum
  Anzeigen und Beenden: Kein Tab hier hat es. Öffnet der Nutzer einen
  ganzen Tab eines Remotes, entsteht hier ein Tab mit denselben Splits
  (`CreateTab.panes`, aus `SessionPlacement.splits`, `remote-tab-layout.ts`).
  Das ist eine Kopie im Moment des Öffnens; danach gehen beide Layouts ihren
  eigenen Weg. Eine Shell, die hier schon gezeigt wird, bleibt, wo sie ist, und
  fehlt in der Kopie. Passen die Splits nicht zusammen (eine Richtung eines
  späteren Cognos, eine Shell inzwischen beendet), füllt der Rest den Platz.
  Die Angaben kommen von einem anderen Rechner: Verhältnisse werden begrenzt,
  und mehr Panes, als es Shells gibt, entstehen nicht. Warum die Sitzung warten
  muss: Sie braucht das Betriebssystem ihrer Shell schon beim Entstehen, und
  das sagt erst der verbundene Host.
- Übernimmt ein anderes Cogno eine Sitzung, wird sie hier `takenOver`
  (Runtime-Achse, 2.3) und nennt, wo sie jetzt gezeigt wird: Die Shell läuft
  weiter und gehört weiter diesem Fenster. Wird ihr Pane hier geschlossen,
  endet sie, auch beim anderen.
  Die PTY merkt sich die Übernahme, damit auch hört, wer sich erst danach
  anmeldet (eine Übernahme kann ein Andocken kreuzen). „Hier zeigen"
  verwirft die Sitzung und dockt mit einer neuen an
  (`PaneSessionManager.takeBack`, aus dem Pane über `ReattachTerminal` auf dem
  Bus); das Terminal bleibt dabei, Features hören kein `TerminalRemoved`. Ist
  der Rechner dafür nicht verbunden, wartet das Pane wieder auf ihn. Was
  hier getippt wird, geht nach der Übernahme nirgends mehr hin.
  Solange die Shell woanders gezeigt wird, liest das Pane sie mit
  (`SessionHost.readAlong`, `core/terminal/read-along.ts`): in einem eigenen
  Terminal über dem der Sitzung, in der Größe des anderen, mit Scrollbalken
  in beide Richtungen, wenn es größer ist als das Pane. Es zeigt nur: Was dort
  steht, erreicht weder das Modell der Sitzung noch ihr Command-Log noch ihre
  Benachrichtigungen – das tut das Cogno, das die Shell zeigt. Seine Prompts
  zeichnet es wie die eigenen, nach der eigenen Konfiguration, aus einem
  Wegwerf-Modell (`SessionModel` mit `RECORDS_NOTHING`), dem niemand zuhört;
  ohne Menü, denn was das anbietet, wirkt auf die Sitzung. Die Dauer fehlt
  dort: Sie misst Cogno vom Enter an, und hier wird nichts getippt. Der
  Kopf des Panes sagt, wer tippt und wer nur liest (`pane-tag.ts`), auf beiden
  Seiten gleich: beim Mitleser kräftig mit „Take over“, bei dem, der zeigt,
  leise mit „Stop“. Den Rechner, auf dem die Shell läuft, nennt er dann nicht
  noch einmal. Ein Terminal, das allein steht, hat solange einen Kopf. Ein gestoppter Mitleser sieht nur noch, wer die Shell benutzt,
  bis sie erneut übernommen wird: Dann versucht das Pane es wieder. Das Andocken
  geschieht auch von selbst, wenn der Host meldet, dass die Shell wieder frei
  ist: Die Sitzung, die noch wartet, nennt das als Fakt (`handedBack`), die
  Sitzungsfabrik dockt neu an.
- **Ein Pane geht nur, wenn der Nutzer es will** (`closesPane`): wenn die
  Shell selbst endete (`exit`) oder der Nutzer beim Host auflegte (`hungUp`).
  Jedes andere Ende lässt das Pane stehen, und es sagt, was geschah. Bricht
  die Verbindung zu einem anderen Rechner ab, wartet das Pane wieder auf ihn
  – die Shell läuft dort womöglich weiter. Endet eine Shell dieses Rechners
  anders (von einem anderen Cogno beendet, PTY kaputt), bietet das Pane eine
  neue an (`SessionHost.retry`; läuft die alte noch, wird sie gezeigt).
- **Die Sitzungsfabrik** (`grid-list/+state/`) ist in drei Teile geschnitten:
  `PaneSessionManager` entscheidet, was ein Pane bekommt, und hält die
  Sitzungen und den Platz jedes Panes auf dem Bildschirm; `SessionScopeBuilder`
  baut eine Sitzung samt ihrem Injector und baut sie wieder ab – auch ihre
  Ansicht aus dem DOM, damit eine ersetzte Sitzung keine zurücklässt;
  `WaitingPanes` führt die Panes, die auf ihren Rechner warten.
- **Die Plätze pflegt die Workbench** (`SessionPlacementPublisher`): Für jede
  laufende Shell dieses Rechners sagt sie dem Host, wo sie sitzt, und wieder,
  wenn sich Workspace, Tab, Lage im Tab, Titel oder Verzeichnis ändern, auch
  während ein anderer Rechner sie zeigt. Eine Shell eines
  anderen Rechners, die hier gezeigt wird, behält den Platz im Cogno, zu dem
  sie gehört.

Grenze: Das Sitzungsmodell entsteht beim Andocken aus dem Behalt neu. Was
vor dessen Anfang lag, kennt es nicht — etwa eine vor langer Zeit gestartete
innere Shell (`wsl`, `ssh`), in der die Sitzung noch steckt.

**Der Host steht im Shell-Kontext** (`host`, fehlt für diesen Rechner). Eine
Shell, die in einer Sitzung auf einem Host gestartet wird, bleibt auf ihm.
Daran hängen zwei Dinge:

- **Nichts von dort wird hier geöffnet oder gestartet.** Pfade eines solchen
  Kontexts gehören dem anderen Rechner. `CommandRunnerHostService` und
  `FilesystemHostService` (`core/session/exec/`) fassen diesen Rechner nie
  selbst an: Sie fragen den Host der Sitzung (2.7.1, „Läufe und Dateien"),
  für eine Sitzung hier wie dort mit demselben Code, ohne Weiche nach dem
  Host. So gehen `run` und `fs` der Sitzungs-API auf einem Remote wie hier,
  und mit ihnen das Git-Panel und die Pfad-Vervollständigung. Ein Link auf
  einen Pfad wird dort nur kopiert, nie geöffnet (`LinkHandler`);
  Web-Adressen öffnen sich wie überall. Ebenso öffnet das Git-Feature dort
  keine Datei und bietet keinen Ordner-Dialog an: Beides meint diesen
  Rechner. Der History-Import liest die Datei dieses Rechners und läuft für
  einen Host nicht.
- **Die Historie ist je Rechner getrennt.** `shell_context` führt den Host im
  Schlüssel (2.4), Kommandos und Verzeichnisse zweier Rechner mischen sich
  nicht.

**Die Shell-Integration gehört dem Cogno, das die Shell startet.** Die
Skripte stehen in `core/session/shells/`; `ShellIntegrationWriter` reicht sie
beim Laden der Config mit ihrer Version (`INTEGRATION_VERSION`) an den Host
dieses Rechners (`InstallShellIntegration`), und der legt sie unter
`~/.cogno/shell-integration/<version>/` ab, wenn eine Datei fehlt. Jede
Version hat ihr eigenes Verzeichnis. Ein Start nennt die Version, deren
Skripte die Shell lädt (`SpawnOptions.integration_version`). Die Pfade
kommen über die Leitung: der Host nimmt nur relative Pfade unterhalb seines
Integrationsverzeichnisses an. Auf einen anderen Rechner wird nichts gelegt:
was dort startet, startet das Cogno dort mit seinen eigenen Skripten.

#### 2.7.3 Koppeln und Verbinden

**Der eine Weg zu einem anderen Rechner.** **Koppeln** ist das einmalige
Kennenlernen zweier Rechner, **Verbinden** jeder spätere Zugriff. Ein
gekoppelter Rechner ist ein Remote: Über die Verbindung läuft das
Host-Protokoll (2.7.1), mit Übernehmen und Zurückholen und Programm-Status.

- **Identität.** Jeder Rechner hat einen geheimen Schlüssel (`pairing-key`);
  der öffentliche Teil ist seine ID. iroh beweist beim Aufbau jeder
  Verbindung beiden Seiten die ID der anderen.
- **Erreichbar erst nach einer Handlung des Nutzers.** Der Endpunkt läuft
  nur, solange das Remote-Feature an ist **und** ein Rechner gekoppelt oder
  „Koppeln" offen ist. Ein Cogno, das niemand gekoppelt hat, kündigt nichts
  an, bindet keinen Port und verbindet sich mit keinem Relay. Das entscheidet
  die App (`Pairing::follow`), nicht ein Fenster: `enable` sagt nur, dass das
  Feature an ist und mit welchem Relay. Wer „Koppeln" öffnet, ohne dass ein
  Rechner gekoppelt ist, wird vorher gefragt (`RemoteReachablePrompt`, im
  Feature): Der Dialog sagt, was angekündigt wird und was das Relay sieht.
  Gemerkt wird die Zustimmung nicht - erreichbar hält den Rechner die
  Kopplung selbst (`paired.json`). Schließt „Koppeln", ohne dass gekoppelt
  wurde, oder endet die letzte Kopplung, stoppt der Endpunkt wieder, nach den
  Gesprächen zum Koppeln, die noch laufen; das nächste Öffnen fragt erneut.
- **Finden im lokalen Netz.** Solange der Endpunkt läuft, kündigt die
  App ihre ID mit ihren Adressen im lokalen Netz an (mDNS, Dienst
  `_cogno._udp`): So findet ein gekoppelter Rechner sie ohne Server. Ihren
  **Namen** kündigt sie nur an, solange der Nutzer „Koppeln" offen hat –
  höchstens fünf Minuten am Stück: Dann schließt die App es selbst, nach
  einer Kopplung, die gerade läuft, und die Seite bietet „Open again". Nur
  dann steht sie bei anderen, die ebenfalls „Koppeln" offen haben, unter
  „Rechner in der Nähe", und nur dann nimmt sie eine Anfrage zum Koppeln an.
  Gekoppelte Rechner stehen dort nicht; sie stehen als Remotes im Panel.
- **Koppeln.** B wählt A unter „Rechner in der Nähe" und fragt an
  (`cogno/pair/1`), mit seinem Namen. A fragt seinen Nutzer, ob es
  weitergeht, und erst dann zeigen beide dieselbe sechsstellige
  **Prüfzahl**; der Nutzer vergleicht sie und bestätigt auf beiden Rechnern.
  Erst wenn beide bestätigt haben, speichern beide einander. Die Prüfzahl
  entsteht aus beiden IDs und je einer frischen Zufallszahl; B legt sich auf
  seine fest, bevor A ihre nennt. B kennt die Zahl aber, bevor A sie zeigt,
  und könnte abbrechen, bis eine passt. Deshalb kostet jede Zahl auf A einen
  Klick des Nutzers, und ein Rechner steckt immer nur in einer Kopplung,
  angefragt oder anfragend; weitere Anfragen lehnt er ab. Ein Rechner, der
  sich im Netz nur als A oder B ausgibt, kann so keine passende Zahl
  herbeirechnen: Je Klick trifft er sie mit eins zu einer Million. Eine
  Anfrage, die niemand bestätigt, verfällt nach zwei Minuten. Jede Antwort
  nennt die Frage, zu der sie gehört (die Zahl, oder keine für „weiter?"): Eine
  Zahl, die niemand sah, bestätigt niemand.
- **Wie ein Rechner sich nennt, ist fremde Eingabe.** Steuerzeichen,
  unsichtbare und richtungsändernde Zeichen fallen weg, mehr als 64 Zeichen
  auch, bevor der Name gezeigt oder gespeichert wird (`name.rs`).
- **Wer nicht gekoppelt ist, bekommt wenig.** Höchstens acht solche Rechner
  werden zugleich angehört, jeder nur einmal, und wer nach drei Sekunden nicht
  sagt, was er will, ist weg. Gekoppelte Rechner zählen nicht mit. Hat der
  Nutzer einen Rechner abgelehnt oder nicht geantwortet, wird er zehn Sekunden
  lang nicht erneut nach ihm gefragt. Endete die Anfrage anders, etwa weil sie
  dort abgebrochen wurde, sind es zwei. Öffnet er „Koppeln" neu, gilt beides
  nicht mehr.
- **Ablage.** Der eigene geheime Schlüssel und die Liste der gekoppelten
  Rechner (`paired.json`: Name, ID; Server in `paired-servers.json`, 2.7.4)
  liegen in Cognos Home, nur für den
  Eigentümer lesbar wie `host.json`, und nur die App schreibt sie. Der
  Schlüssel ist das einzige dauerhafte Geheimnis. Die Config bleibt die Datei
  des Nutzers: Eine Kopplung entsteht durch den Handschlag und gilt nur mit
  diesem Schlüssel, sie wandert nicht mit, wenn jemand seine Config kopiert.
  Wer aber Cognos ganzes Home auf einen zweiten Rechner kopiert, gibt ihm
  dieselbe Identität.
- **Verbinden.** Verbunden wird, wenn der Nutzer es im Remote-Panel verlangt
  oder ein Pane den Rechner braucht, ohne Rückfrage auf der anderen Seite.
  Die App nimmt Verbindungen gekoppelter Rechner an, solange Cogno mit dem
  Remote-Feature läuft. Ist es aus oder kein Rechner gekoppelt, gibt es
  keinen Endpunkt und keinen offenen Port.
- **Erreichbar bleiben.** Dass Cogno ohne Fenster weiterläuft und der
  Rechner nicht einschläft, sagen `general.background` und
  `general.keep_awake` (2.6, Entscheidung 8), nicht das Remote-Feature.
- **Am gekoppelten Rechner** lässt sich nur der Name ändern, und er lässt
  sich entkoppeln. Der Name ist Anzeige: Panes, Verbindung und Historie
  hängen an der ID und bleiben beim Umbenennen, was sie sind. Wird ein
  Rechner erneut gekoppelt, behält er den Namen, den der Nutzer ihm gab. Entkoppeln sagt es dem anderen, wenn er erreichbar ist;
  sonst lehnt er beim nächsten Versuch ab (`notPaired`) und bietet dort das
  Entfernen an. Wer auch entkoppelt hat: Beide Seiten trennen sofort, was
  zwischen ihnen steht, die angenommenen Verbindungen wie die eigene
  (`PairingEvents::unpaired`).
- **Geschützt** ist der Weg durch QUIC mit gegenseitig bewiesenen IDs: Die
  App spricht dort nur mit Rechnern ihrer Liste und, solange „Koppeln" offen
  ist, mit einem, der koppeln will. HTTP spricht sie nicht.
- **Über Netzgrenzen.** Im lokalen Netz braucht es keinen Server. Für
  Rechner in verschiedenen Netzen kommt ein **Relay** dazu, ein
  unverändertes `iroh-relay`: Über es findet ein Rechner den anderen an
  dessen ID, die beiden öffnen mit seiner Hilfe einen direkten Weg durch
  ihre Router, und wo das nicht geht, leitet es die verschlüsselten Pakete
  weiter. Es sieht, welche IDs miteinander sprechen, ihre IP-Adressen und
  wie viel, nie den Inhalt. Seine Adresse steht in der Config
  (`feature.remote.relay`, Standard `https://relay.cogno.rocks`, `off` für
  nur das lokale Netz). Das Feature (`RemoteReach`) liest sie und gibt sie
  beim Einschalten mit (`PairingPort.enable(relay)`), auch wieder, wenn sie
  sich ändert; Core liest sie nicht. Alles, was Remote einstellt, steht unter
  `feature.remote`, damit der Nutzer es an einem Ort findet. Den Endpunkt führt die App: Sie lässt ihn, wie er
  ist, wenn er schon mit diesem Relay läuft, und startet ihn einmal neu,
  wenn ein anderes verlangt wird - gleich, wie viele Fenster fragen; dabei
  schließt „Koppeln". Ist das Relay nicht erreichbar,
  bleibt das lokale Netz, wie es ist. Dienste Dritter werden nicht benutzt.
- **Einladung.** Für einen Rechner in einem anderen Netz gibt es keine Liste
  „in der Nähe": A zeigt seine ID zum Kopieren (die Einladung, nur wenn ein
  Relay gesetzt ist), B fügt sie ein. Danach derselbe Handschlag mit
  Prüfzahl, und auch dafür muss „Koppeln" auf A offen sein. Die Einladung
  ist kein Geheimnis: Ohne die Bestätigung auf beiden Rechnern koppelt sie
  niemanden. Einen Treffpunkt-Dienst und Codes gibt es nicht.

#### 2.7.4 Ein Rechner ohne App: `cogno-server`

> Gebaut sind der Teil, der beim Koppeln schützt („Zugriff nur in eine
> Richtung", in `cogno-pairing` und im Remote-Panel), und das Programm mit
> `run`, `pair`, `machines` und `remove` (`src-tauri/crates/cogno-server`).
> Noch Entwurf sind `install`, `update`, `uninstall`, die Version im
> `HostHello` und die Auslieferung (#285 bis #287).

Auf einem Server, einem Raspberry Pi oder einem NAS läuft keine App. Dort hält
ein kleines Programm ohne Oberfläche den Host: **`cogno-server`**, nur für
Linux. Im Remote-Panel ist der Rechner ein Remote wie jeder andere: eine Shell
öffnen, eine laufende übernehmen, darin arbeiten. Alles, was ein Mensch sieht,
macht das Cogno, das sich verbindet.

**Derselbe Host, zweimal verpackt.** Am Desktop steckt er in der App, daran
ändert sich nichts; einen Hintergrunddienst gibt es dort weiterhin nicht. Auf
dem Server ist `cogno-server` das, was am Desktop die App für ihren Host ist.

| Crate | Besitzt | Kennt nicht |
|---|---|---|
| `cogno-host` | Shells, Protokoll, wie bisher. Neu: Der Prozess, der den Host hält, kann ihm Profile und Shell-Integration direkt geben (`LocalHost`) | iroh |
| `cogno-pairing` | Wie bisher: Identität, gekoppelte Rechner, Endpunkt, Ankündigung, Handschlag, Annehmen samt `HOST_ALPN` und `refusal` | Tauri, Fenster, das Anwählen, `CommandError` |
| App | Fenster, das Anwählen (`dial.rs`) und seine Tests, Fehlercodes für die Webview | |
| `cogno-server` (neu) | Dienst, Befehle im Terminal, Update | Tauri |

Heute kann ein Profil nur ein Client dieses Rechners anbieten, und das Angebot
endet mit seiner Verbindung (`OfferProfiles`). Die App bleibt dabei. Der Dienst
hat keinen solchen Client und braucht deshalb den direkten Weg. Sein Angebot
gilt, solange er läuft; bietet ein Client etwas an, gilt so lange dessen.

`PairingEvents` bleibt die Grenze: Die App fragt damit in einem Fenster,
`cogno-server` im Terminal. Das Crate steht im Workspace, aber nicht in
`default-members`: Der Bau der App baut es nicht mit, CI prüft den ganzen
Workspace.

**Ein Programm je Benutzer**, mit dessen Rechten und nie als root (es startet
dann nicht). Was jemand auf dem Server darf, entscheiden damit die Rechte
dieses Benutzers, Cogno hat keine eigene Rechteverwaltung. Teilen sich mehrere
einen Benutzer, sehen sie dieselben Shells und können sie übernehmen.

**Ein eigenes Home**, `~/.cogno-server`, mit eigener Identität und eigener
`host.json`. So kommen sich App und Programm nie in die Quere, gleich, was
zuerst startet. Nötig ist das Programm neben der App nicht: Läuft die App, sagen
`install` und `pair` das und verweisen auf deren Remote-Panel. Der Dienst
selbst prüft es nicht, er startet mit dem Rechner und damit meist vor ihr.

**Zugriff nur in eine Richtung.** Ein Server wird erreicht und erreicht
niemanden: Auf ihm haben womöglich andere Zugang, und wer ihn übernimmt, soll
nicht auf die Rechner kommen, die mit ihm gekoppelt sind.

- **Der geschützte Rechner entscheidet.** Server stehen bei ihm in einer eigenen
  Datei, `paired-servers.json`. Anwählen darf er sie, angenommen werden
  Verbindungen nur von Rechnern aus `paired.json`. Ein älteres Cogno kennt die
  Datei nicht: Es lehnt einen Server ab, überschreibt sie nie und kann sonst
  alles wie bisher.
- **Beim Koppeln sagt der Server, was er ist** (`Offer.server`). Das verringert
  nur seinen Zugang. Ein schon übernommener Server könnte es verschweigen;
  darum nennt die Frage nach der Prüfzahl **immer**, was erlaubt wird: „You can
  open shells on pi. pi cannot open any here." oder „You and pi can open shells
  on each other's machine."
- **Ein Server bleibt einer.** Sagt ein Rechner aus `paired-servers.json`
  beim Koppeln nicht mehr, dass er einer ist, koppelt dieser Rechner nicht,
  bevor eine Zahl erscheint; was ein Server von sich aus anfragt, lehnt er
  ab. Steht ein Rechner in beiden Dateien, weil ein älteres Cogno ihn koppelte,
  gilt er als Server. Nennt sich umgekehrt ein Rechner aus `paired.json` jetzt
  Server, zieht er um, behält seinen Namen und darf nicht mehr herein. Ist die Datei nicht zu lesen,
  darf niemand herein.
- **Zu alte Cognos** würden beide Richtungen speichern. Deshalb sagt ein
  Rechner in seiner Anfrage, dass er Server kennt (`Pair.knowsServers`). Fehlt
  das, lehnt der Server ab, bevor eine Zahl erscheint, und sein Terminal sagt,
  welcher Rechner ein Update braucht. Das alte Cogno zeigt dabei nur, dass nicht
  gekoppelt wurde. Die Felder kommen zu `cogno/pair/1` dazu, zwischen zwei
  Desktops ändert sich nichts.
- **Der Server wählt nie jemanden an**, auch nicht zum Entkoppeln: Entfernt man
  dort einen Rechner, trennt er ihn, und dieser hört beim nächsten Versuch
  `notPaired` wie bisher. Umgekehrt erfährt ein Server, der gerade nicht
  erreichbar ist, nicht, dass ihn ein Laptop entfernt hat (#293).

**Koppeln im Terminal.** `cogno-server pair` öffnet „Koppeln" für fünf Minuten
und zeigt die Einladung. Der Handschlag ist der aus 2.7.3, der Server ist immer
der Angefragte:

1. „'MacBook' wants to pair. Continue?" Diese Frage muss vor der Zahl stehen:
   Jede Zahl kostet auf A eine Antwort, sonst ließe sich eine passende
   herbeiraten (2.7.3).
2. Der Laptop zeigt die Zahl, und man **tippt sie auf dem Server ein**; der
   Server zeigt sie nicht. Ein „y" genügte nicht: Wer nicht hinsieht, koppelte
   womöglich einen Fremden, der unter demselben Namen zuerst fragte. Eine falsche
   Zahl beendet den Versuch.
3. Auf dem Laptop bestätigt man wie bisher mit einem Klick, aber auf eine andere
   Frage: „Type this number on pi. Did pi accept it?" Der Laptop kann das nicht
   selbst wissen. Ein Rechner, der sich nur als der Server ausgibt, behauptete
   es einfach.

- **Jede Antwort gilt einer Frage** (2.7.3). Was vor ihr getippt wurde, zählt
  nicht.
- **Nur solange der Befehl läuft.** Strg-C oder eine abgebrochene Verbindung
  schließt „Koppeln".
- **Namen sind auf einem Server eindeutig:** Ein zweites „MacBook-Pro" bekommt
  die nächste freie Nummer („MacBook-Pro 2", `MachineList::keep_apart`). Die Listen zeigen dazu den Anfang der ID.

| Befehl | Tut |
|---|---|
| `run` | ist der Dienst: läuft im Vordergrund, bis er beendet wird. `install` richtet genau das ein |
| `install` | richtet den Dienst ein und startet ihn |
| `pair` | koppelt einen Rechner |
| `machines` | zeigt die gekoppelten und ob sie verbunden sind |
| `remove` | zeigt die Liste zur Auswahl und entfernt einen; die Shells, die er startete, enden |
| `update` | bringt die neueste Version |
| `uninstall` | beendet und entfernt den Dienst |

**Befehl und Dienst sind zwei Prozesse.** Endpunkt und `paired.json` gehören
dem Dienst; kein Befehl schreibt die Datei selbst, sonst nähme der Dienst einen
entfernten Rechner weiter an. Die Befehle sprechen mit ihm über einen Unix-Socket
in seinem Home. Das Home gehört nur dem Benutzer (0700), sonst startet der Dienst
nicht, und er prüft, wer sich am Socket meldet. Der Socket ist zugleich die
Sperre gegen einen zweiten Dienst: Antwortet dort jemand, läuft einer. Ein
liegen gebliebener wird ersetzt, und damit zwei gleichzeitige Starts sich
dabei nicht überholen, sehen sie nacheinander nach (Dateisperre auf dem Home,
nur für den Start). Der Dienst nimmt den Socket, bevor er etwas schreibt. Wer an den Host selbst will (`host.json`),
muss sich in einer festen Frist ausweisen, und die Zahl der Wartenden ist
begrenzt: Kommt einer mehr, fliegt der, der am längsten wartet, damit ein
Fremder die App nie aussperrt (`MAX_UNPROVEN` in `local_host`, gilt auch in der App): Auf einem Server sitzen andere Benutzer auf demselben Rechner. Das Host-Protokoll bleibt davon frei: Koppeln
ist keine Sache des Hosts. Wer auf dem Server eine Shell hat, kann damit auch
koppeln und entfernen. Das ist so gewollt und nicht zu verhindern: Er ist dieser
Benutzer.

**Shells.**

- **Neue sind von Anfang an erlaubt.** Der Dienst bietet seinem Host ein Profil
  an: die Login-Shell des Benutzers, wenn es Bash oder Zsh ist, sonst Bash.
  Fehlt auch das, sagt es `install`. Den Befehl `cogno` gibt es in diesen Shells
  nicht (`inject_cogno_cli: false`), er zeigte sonst auf `cogno-server`.
- **Die Shell-Integration** bringt das Programm mit. Skripte und ihre Version
  haben weiter eine Quelle, `core/session/shells/`. Version und Pfade stehen
  in `integration.json` neben den Skripten. Beide Seiten lesen die Datei: die
  App beim Bauen des Frontends (`shell-integration.manifest.ts`), das Programm
  in seinem `build.rs`, das Bash und Zsh einbettet. Der Laptop muss die Marker
  älterer Skripte verstehen, denn ein Server wird seltener aktualisiert.
- **Wer öffnet, beendet** (2.7.1), unverändert. Die Shells enden außerdem mit
  dem Dienst, also auch bei einem Update oder Neustart des Rechners.
- **Git** läuft mit dem, was der Benutzer dort eingerichtet hat. Anmeldungen
  über Cogno und Rückfragen von ssh gibt es auf einem Server noch nicht (#225),
  ebenso keinen Status von Coding-Agents, der über Hooks kommt: Die trägt die
  App ein. Was ein Programm selbst über sein Terminal meldet, geht.

**Am Desktop** kommen drei Dinge dazu, alle in Verträgen, die das Remote-Panel
schon benutzt:

- `PairingCheck` sagt, was erlaubt wird (beide Richtungen oder nur eine).
- Ein Remote sagt, ob er ein Server ist und welche Version dort läuft.
- Wurde dieser Rechner auf dem Server entfernt, bietet das Panel wie bisher das
  Entfernen an (`notPaired`), sobald man es erneut versucht.

Übernehmen zwischen zwei Laptops auf einem Server kann der Host schon.

**Die Zwischenablage** bleibt, wie sie ist: Ein Programm in einer Shell darf sie
beschreiben, auch auf einem Server (`clipboard.write`, OSC 52). Kopieren aus
Programmen dort soll gehen. Ein übernommener Server könnte so einen Befehl
ablegen, den man lokal einfügt; wer das nicht will, stellt es ab.

**Dienst.** `install` schreibt eine systemd-Unit des Benutzers und prüft, ob sie
auch ohne Anmeldung läuft (`loginctl enable-linger`); verlangt das System dafür
einen Administrator, nennt es den Befehl. Ohne das endeten die Shells, sobald die
ssh-Sitzung endet. Ohne systemd sagt es, wie man das Programm selbst startet. Die
Unit schränkt die Shells nicht ein (`NoNewPrivileges` und Ähnliches bräche
`sudo`). Der Endpunkt folgt derselben Regel wie in der App: Er läuft nur, solange
ein Rechner gekoppelt oder „Koppeln" offen ist. Das Relay ist
`relay.cogno.rocks`, ein anderes nennt `run --relay <url|off>` und später
`install --relay <url|off>`; beide Seiten müssen dasselbe benutzen.

**Update.** Nie von selbst, denn es beendet die Shells.

- Der Host nennt seine Version im `HostHello` (ein Feld, das ältere überlesen).
  Ist die eines Servers älter als dieses Cogno, sagt es das Remote-Panel. Der
  Server fragt von sich aus nirgends nach.
- `update` fragt `dl.cogno.rocks` über denselben Weg wie die App und prüft die
  Unterschrift mit demselben Schlüssel (`minisign-verify`). Die Unterschrift
  nennt auch den Dateinamen: Er muss Programm, Prozessor und eine **neuere**
  Version nennen. Sonst ließe sich eine alte Fassung mit bekannter Lücke
  unterschieben.
- **Den Tausch macht der Dienst, nicht der Befehl.** Der Befehl läuft womöglich in
  einer Shell, die der Neustart beendet. Der Dienst fragt nach, wenn Shells
  laufen, ersetzt die Datei in einem Schritt und beendet sich; systemd startet
  die neue. Ohne systemd sagt er, dass man ihn neu starten muss.
- Die vorige Datei bleibt daneben liegen. Von selbst zurück geht es in der ersten
  Version nicht.
- Zueinander passen müssen die Versionen nicht: Es gilt der Bereich des
  Protokolls (2.7.1).

**Ausliefern.** `dl.cogno.rocks` bekommt dafür eine eigene Art Datei, das liegt im
Repository des Backends. Eine statisch gebundene Datei je Prozessor, x86-64 und ARM mit
64 Bit, aus demselben Release. Das Skript auf cogno.rocks lädt sie nach
`~/.local/bin` und ruft `install` auf. Beim ersten Mal steht dafür nur HTTPS
ein, die Unterschrift prüft erst das Programm selbst bei jedem Update; wie man sie
von Hand prüft, steht in der Anleitung.

**Sicherheit vor Veröffentlichung.** Der Entwurf ist einmal geprüft. Der fertige
Code wird es vor 0.7.0 noch einmal, von zwei unabhängigen Agenten, und der Server
heißt dort Beta. Eine bezahlte Prüfung kommt, bevor
eine Firma dafür zahlt.

---

## 3. Das Protokoll (`core/api/`)

Das Protokoll ist **die Schnittstelle zwischen Core und Features, in beide
Richtungen** — die Antwort auf die Frage, was ein Git-Panel oder ein
Coding-Agents-Panel von Cogno wissen und tun darf, und was ein Feature
beitragen kann. Es lebt in `core/api/`, dem einzigen Ordner in `core/`, den
Features importieren, und besteht **nur aus Verträgen**:

- **Ports** (Core → Feature): `SessionApi`, `TerminalMonitorPort`,
  `ApplicationConfigurationPort`,
  `ProgramStatusPort`, `TerminalAnimationPort`, `TerminalSearchApi`, `NotificationCenterPort`,
  `TerminalNavigator`, `TerminalPlacementPort`, `TerminalStatusPort`,
  `RemoteShellsPort`, `WorkspacesPort`,
  `ActionCatalog`/`ActionDispatcher`, `CommandRunner`.
- **Contributions** (Feature → Core, `core/api/contributions/`):
  Feature-Manifest und Feature-Code (Abschnitt 6), Side-Menu-Lifecycle,
  Notification-Quellen.

Weil `core/api/` nichts aus `core/` importiert, liegt es unter den übrigen
Core-Schichten (Diagramm in 2.1): Core-intern darf jede Schicht außer der
Maschine einen Vertrag benutzen oder implementieren, den auch Features
brauchen. Wo ein Vertrag Session und Workbench zusammenführt — etwa
`boundSession$`, das „dem Fokus folgt": der Fokus ist Workbench-Wissen, das
Modell Session-Wissen —, liegt die Implementierung in
`core/workbench/api-adapters/`.

Was Features von der Sitzung bekommen, ist
`SessionApi` (`session-api.ts`): `boundSession$`, `cwdChanges$`, `hold()`,
`release()` — implementiert von `TerminalGatewayService`, der dafür Fokus
(Bus und Fakt `focusChanged`) und Session-Registry zusammenführt und in
`core/workbench/api-adapters/` liegt.

Das Protokoll ist zugleich die Stelle, an der Features klein gehalten werden:
Was nicht im Protokoll steht, kann ein Feature nicht tun.

Die Klassifikation formt es, statt Operationen aufzuzählen. Zwei Formen:

**Sitzungsgebundene Features** bekommen `boundSession$` — das Modell der gerade
gemeinten Sitzung: cwd, Shell-Kontext, Kommandos, Eingabezeile, Capabilities.
Damit schreiben Git und Prozess-Info **keine** eigene Fokus- und
cwd-Verdrahtung.

Die Bindung hat benannte Zustände (`unbound`, `active`, `closing`, `closed`).
Jede schreibende Operation prüft unmittelbar vor dem Schreiben erneut
Session-Identität und Capability. Damit kann eine verspätete asynchrone Antwort
nach einem Fokuswechsel nicht in das falsche Terminal schreiben.

**Übergreifende Features** bekommen `TerminalMonitorPort` (Aktivität, Ende und
cwd je Terminal; er und `TerminalPlacementPort` kennen auch die Terminals
verbundener Rechner, die hier nicht offen sind, und der Platz nennt dann den
Rechner), `TerminalStatusPort` (was der Status jedes
Terminals zeigt, mit seiner Priorität; das Remote-Panel zeigt den wichtigsten,
ohne die Agenten zu kennen), `ProgramStatusPort` (was die Programme in den Terminals melden, 3.2, und
`share`: ob gekoppelte Rechner dem hier folgen; das Coding-Agents-Feature
setzt es nach `feature.coding_agents.share`),
`TerminalNavigator.navigateToTerminal(id)` (Workspace,
Tab und Fokus auf ein Terminal bringen), `TerminalNavigator.showTerminal(id)`
(dasselbe für ein Panel, das mit dem Terminal weiterarbeitet: ein Side-Panel,
das die Tastatur hat, behält sie), `TerminalNavigator.openTabAt(cwd, id)`
(neuer Tab in einem Ordner, mit der Shell, auf dem Rechner und im Workspace
dieses Terminals; auch hier behält ein Side-Panel die Tastatur; Konsument
beider: das Git-Panel, das zu einem Worktree geht — zu dessen offenem Tab oder
einem neuen) und als
dessen lesendes Gegenstück
`TerminalPlacementPort.getPlacement(id)` (Workspace und Tab eines Terminals
samt Anzeigereihenfolge, plus `changes$`; Konsument: Coding-Agents-Panel,
gruppiert nach Workspace in Tab-Reihenfolge). Das Sitzungs-Verzeichnis
`SessionApi.sessions$` liefert jede laufende Sitzung als `SessionHandle`
(`terminalId`, `shellContext`, `contextRevision`, `run`); `run` prüft dieselben
Kontext-Guards wie der gebundene Handle, nur statt der Bindung, ob das
Terminal noch genau diese Sitzung führt. Konsument: das Git-Panel, das die
Repositories aller offenen Terminals zeigt und eine begonnene Aktion dort zu
Ende führt, wo sie begann: Was ein Repository ändert, gibt es nur für einen
festgehaltenen Ort (`GitOperationsService.here()`), nie für das, was das
Panel beim nächsten Schritt gerade zeigt.

Features schreiben nicht in die PTY; die API hat dafür keine Operation. Was
in die Eingabezeile schreibt — Autocomplete, History, Composer — ist Core
und nutzt den `InputWriter` der Session direkt. Braucht ein Feature das
einmal, kommt eine Operation mit Identitäts-Check wie bei `run` dazu.

Bindung: Standard „folgt dem Fokus", auf Wunsch **gehalten**. Das Wort *pin*
ist bereits belegt — ein angepinntes Panel steht als Pane neben den Terminals
(`side-menu.service.ts`);
die Bindung heißt deshalb `hold`/`release` — „das Git-Panel hält Terminal 3".
Zustände: `following | held`, orthogonal zu `unbound/active/closing/closed`.

Weil `core/session/` **innen** bleibt, braucht das Protokoll seine
teuersten denkbaren Teile nicht: Overlay-Geometrie
(Cursorzelle, Zellmaße, Ausweichen vor der Seitenleiste), Dropdown-Arbitrierung
und ein `decorate(range, style)`, das die Prompt-Dekoration ohnehin nie hätte
tragen können.

Die **Gegenrichtung** sind die Contributions: Features tragen Panels,
Settings und Notification-Quellen bei, indem sie
Verträge aus `core/api/contributions/` erfüllen; der Feature-Host in
`core/workbench/feature-host/` liest sie. Was dem Protokoll noch fehlt:
Block-Adressierung über `commandId` statt Puffer-Zeilennummern und
Layout-Identität (`{windowId, workspaceId, tabId, sessionId}`, 2.6) für das
Zielspringen von Notifications.

### 3.1 Ports und Schnittstellen

Für Ports und Schnittstellen gelten drei Regeln:

1. **Features haben keine eigenen Ports zum Produkt.** Was ein Feature vom
   Produkt braucht, steht in `core/api/`. Abstraktionen *innerhalb* eines
   Features sind davon unberührt. Braucht ein Feature etwas, das dort fehlt,
   wird die API erweitert — mit dem Feature als erstem Konsumenten
   (Abschnitt 8: keine Operationen ohne Konsumenten).
2. **Quellen werden injiziert, Senken bleiben statisch.** Eine **Quelle**
   liefert etwas, wovon eine Entscheidung abhängt — `OsPlatform.platform()`,
   `Paths.homeDir()`, `Filesystem.readTextFile()`, `Clipboard.readText()`,
   `Database`, `PtyTransport`, `HttpServer`. Sie ist eine konkrete injectable
   Klasse, kein Port; Tests ersetzen sie durch einen Stub-Provider. Eine
   **Senke** nimmt entgegen und gibt nichts zurück, worauf jemand verzweigt —
   `Logger`, `ErrorReporter`. Sie bleibt ein statischer Zugriff, weil sie
   sonst durch jede Hilfsklasse gereicht werden müsste, die einmal etwas
   meldet.

   Der Grund für die Injektion ist nicht Geschmack: `vi.mock` gilt global je
   Testdatei und bricht, sobald sich der Modulgraph verschiebt — eine
   Sammel-Datei im Test-Setup kann Tests kippen, die mit ihr nichts zu tun
   haben. Konstruktor-Injektion kennt diesen Fehler nicht. Für Senken bleibt
   `vi.mock` erlaubt, weil niemand ihr Ergebnis auswertet.

   Ein Dienst, der Plattformaufruf und Sitzungskontext kombiniert
   (`CommandRunner`, `Filesystem` mit Pfadübersetzung nach aktuellem
   Shell-Kontext), ist in `core/session/` implementiert und erreicht
   Features als `boundSession.run`/`.fs`. Einen Vertrag in `core/api/` hat
   nur, was Features selbst benennen: `CommandRunner`; `Filesystem` liegt
   in `core/session/exec/`.
3. **Innerhalb von `core/` gibt es Schnittstellen nur an Besitzgrenzen:**
   die Maschine nach oben (`TerminalMachine`), der Session-Host nach oben
   (`SessionHost`, `SessionModel`, `SessionSnapshot`), die API nach außen.
   Alles andere sind konkrete Klassen. `bootstrap/` bindet die
   Contributions-Liste, die Plattform-Provider und jeden Port aus
   `core/api/` an seine Implementierung (`provide: Port, useExisting:
   Adapter`).

### 3.2 Coding-Agents: ein Leser des Programm-Status

Die Coding-Agents meldeten sich zuerst über **Hooks**, die Cogno in die
Config jedes Agenten schrieb: ein Adapter je Agent, ein Config-Format je
Agent, ein Hook-Skript je Shell, eine Freigabe in Codex, und eine Zuordnung
zum Terminal über Sitzungs-ID, Ordner und Startzeit, weil Hooks in einem
Hintergrunddienst kein Terminal kennen. Das alles entfällt: Die Agenten
melden ihren Stand selbst im Terminal (OSC 7501), und der Host liest ihn
dort (2.7.1, „Programm-Status"). Ein Agent, der nicht meldet, wird nicht
gezeigt.

Deshalb gilt:

1. **Der Status ist eine Tatsache über das Terminal, nicht über Agenten.**
   Core führt ihn je Terminal und gibt ihn Features über `ProgramStatusPort`
   (`core/api`): die Records, ob das Programm noch läuft, der Rechner, und ob
   der Stand still ist (nachgespielt, oder ein anderes Fenster
   benachrichtigt). Neuigkeit ist ein Stand nur, wenn er ankommt: Wer später
   liest, bekommt ihn still. Auch für Terminals, die kein Pane hier hat.
   Core zeigt ihn selbst nirgends.
2. **Ein Agent ist ein Programm mit bekannter `app`.** Das Feature hält eine
   Liste (`known-agents.ts`): je Agent der Name und die `app`-Werte, an
   denen er erkannt wird, mehrere je Agent (`claude-code`, `claude`), falls
   ein Agent seinen ändert. Ein neuer Agent ist ein Eintrag; nichts
   unterscheidet Agenten per `if`/`switch`. Programme mit anderer oder ohne
   `app` gehen das Feature nichts an; für sie kommt später ein eigenes Panel.
3. **Der Schlüssel ist das Terminal.** Eine Karte je Terminal, dessen
   Wurzel-Record einen bekannten Agenten nennt. Sie zeigt, was der Record
   hergibt - Zustand, Art der Blockade, `title`, `msg`, Fortschritt -, die
   weiteren Records des Terminals darunter, und woran der Nutzer das Terminal
   erkennt: den Tab-Namen (`TerminalPlacementPort`), in den der Agent selbst
   schreibt, was er tut, und den Ordner (`TerminalMonitorPort`). Sitzungs-ID,
   Prompt-Text, Modell und Subagenten aus den Hooks gibt es nicht mehr.
4. **Am Tab steht, dass ein Agent läuft.** Das Feature meldet je Terminal
   einen Indikator über `TerminalAnimationPort` an. Die Indikatoren sind die
   Standardindikatoren aus `shared/ui` (`StatusIndicator`: Motiv und
   Stimmung, beides benannt und typisiert); ein Feature sagt nur, welche es
   will und mit welchem Gewicht. Für Agenten: das Gesicht, je Zustand ein
   eigenes: `idle` ruhig, `working` beschäftigt, `blocked` fragend, `error`
   gescheitert, `done` zufrieden.

   **Bewegung, für alle Indikatoren auf dieselbe Weise:** Kein Indikator
   lässt eine Animation laufen, die nicht endet - eine Daueranimation lässt den
   Compositor jeden Frame zeichnen, solange sie zu sehen ist. Ein Indikator
   hält eine Pose und gleitet im Takt in eine zweite - ein Übergang auf
   `transform`, kürzer als der Takt, sodass er vor dem nächsten wieder
   steht. Gezeichnet wird nur, solange er gleitet.
   Ein Takt ist eine Klasse am Wurzelelement. Die Takte und welche Stimmung
   sich zu welchem bewegt, stehen an einer Stelle:
   `shared/ui/status-indicator/status-beats.ts` (`STATUS_BEATS`, dort auch,
   wie man eine Bewegung hinzufügt). Gehalten werden sie von
   `StatusBeatService` (`core/workbench/busy-indicator`), und nur solange
   ein Indikator, der an seinem Terminal zu sehen ist, sich zu ihnen bewegt, das Fenster zu sehen ist
   und der Nutzer keine reduzierte Bewegung wünscht. Der Indikator liest die
   Klasse nur im CSS - wie die Farbvariablen des Themes -, `shared/ui` bleibt
   ohne Zustand. Ein Test hält fest, dass im Indikator keine Daueranimation
   steht und jeder im CSS benutzte Takt angemeldet ist. Was einmal abläuft und
   endet - das Einblenden -, darf eine Animation sein.
5. **Benachrichtigt wird nur für Agenten**: bei `done`, `blocked` und
   `error`, nicht bei einem nachgespielten Stand.
6. **Die Karte endet**, wenn das Programm fort ist, sein Record gelöscht
   wird (`clear`) oder das Terminal endet.
7. **Alte Hooks räumt niemand weg.** Cogno ist Alpha: Was eine frühere
   Version in die Configs der Agenten und nach `~/.cogno/coding-agents/`
   geschrieben hat, bleibt liegen und läuft ins Leere. Dafür tut
   `cogno hook` nichts und endet ohne Fehler: Ein Agent hält einen
   scheiternden Hook für einen Fehler und weist damit jeden Schritt ab.
8. **Cogno als MCP-Server eines Agenten** (`cogno mcp`, 2.1) trägt der
   Block des Features im Settings-Panel (`settingsBlocks`, 5) mit dem eigenen
   Befehl des Agenten ein (`claude mcp add|remove|get`,
   `codex mcp …`), nie durch Schreiben seiner Dateien: Das Format, die
   Freigaben und der Ort bleiben beim Agenten, und was der Nutzer dort ändert,
   gilt. Je Agent steht der Befehl in `known-agents.ts` (`mcp`); `platform`
   führt ihn im PATH eines neuen Terminals aus und meldet nur den Exit-Code
   (`run_agent_program`), in einer eigenen Prozessgruppe (Windows: Job), damit
   eine Zeitüberschreitung auch beendet, was er gestartet hat. Eingetragen
   wird der Starter (`~/.cogno/bin/cogno`), dessen Pfad Updates überlebt;
   unter Windows das Binary selbst, denn der Starter ist dort eine `.cmd`, die
   node ohne Shell nicht startet, und Updates landen im selben Ordner. Ob Cogno eingetragen
   ist, fragt der Block den Agenten einmal je Öffnung der Settings und wieder,
   wenn der Nutzer es will (5, `MountedSettingsBlocks`); gemerkt wird nichts. Gezeigt werden nur Agenten, deren Programm gefunden wird.

Es entfallen: die Provider und ihr Transport, die Installation beim Start
und ihre Einstellungen, der Binder, `TerminalIpcPort`,
`TerminalProcessesPort` samt `terminal_processes`, `programGone$` und
`HookSharingPort` (dafür `ProgramStatusPort.share`).

---

## 4. Robustheit

Vier prüfbare Anforderungen:

1. **Jede Naht hat einen benannten Fehlerzustand**, nicht nur ein `try/catch`.
2. **Jeder Degradationspfad hat einen Test.**
3. **Degradation ist sichtbar.** Still verlorene Fähigkeit ist schlimmer als ein
   Fehler.
4. **Keine Korruption der Eingabezeile.** Im Zweifel nichts tun statt raten.

Punkt 4 ist der kritischste Bereich überhaupt: das Kommandozeilen-Modell
rekonstruiert Text und Cursorposition aus dem xterm-Buffer. Liegt es falsch,
schreibt Cogno an die falsche Stelle in einer Zeile, die der Nutzer gleich
ausführt. Ein Absturz wäre harmloser. Dorthin gehört die meiste Testarbeit.

Punkt 3 hat ein Lehrbuch-Gegenbeispiel im Code: `clipboard.handler.ts`
meldet bei mehrzeiligem Paste `composerRequested` und kehrt zurück — der
Aufruf erreicht das `terminal.paste()` nie. Hört niemand zu, ist der mehrzeilige Paste **still weg**.

Fehlerisolation im Rendering geht **nicht** per `try/catch` um `ngComponentOutlet`:
`refreshView` wirft weiter *und* markiert Vorfahren erneut dirty (Dauerschleife),
`ApplicationRef.synchronizeOnce` hat keinen Guard pro View, `@defer`/`@error`
greift nur beim Nachladen. Einziger Weg: View detachen und `detectChanges()`
selbst in `try/catch` rufen.

### 4.1 Bestehende Degradationszustände

| Pfad | Zustand |
|---|---|
| History-DB fehlt | ✅ `session-command-log.ts` |
| Suggestor wirft/timeout | ✅ `terminal-autocomplete.service.ts` (Timeout, `rejected` je Suggestor) |
| Marker desynchronisiert | ✅ `validateRange` |
| Prompt-Dekoration aus | ✅ `disposeMarkers()`/`refreshMarkers()` — der Alt-Screen-Pfad macht das täglich |
| `suggestor.matches()` wirft | ✅ `suggestorMatches` in `terminal-autocomplete.service.ts` |
| Composer fehlt | ❌ Paste still verloren |
| Prompt-Renderer wirft beim DOM-Bau | ❌ |
| Kommandozeilen-Modell liegt falsch | ❌ kein Erkennungspfad |
| Gebundenes Terminal stirbt | ✅ Bindung meldet `closing`/`closed` (`bound-session.tracker.ts`) |
| Command-Log langsam oder Schreibfehler | ✅ begrenzte Queue, Verlustzähler, Backoff, einmalige Meldung (`session-command-log.ts`, `command-log.health.ts`) |
| Gefälschte `COGNO:*`-Sequenz aus Programmausgabe | ✅ `COGNO_SESSION_TOKEN`-Prüfung mit Zähler (`session-model.ts`) |
| Shell-Kontext wechselt (ssh/wsl/su) ohne Handshake | ✅ unbekannter Kontext in der Kontext-Zeitachse (`session-model.ts`) |
| Prozess ohne Terminal fragt (ssh: Passphrase, Host-Key) | ✅ Frage der Art `prompt` geht an `answers.prompt` des Laufs, sonst an den nackten Workbench-Dialog; Abbruch = fehlgeschlagener Lesevorgang, Prozessende schließt den Dialog (`run_questions.rs`, `askpass.rs`, `command-runner-host.service.ts`, `process-prompt.service.ts`) |
| git braucht Zugangsdaten für einen Origin ohne Anmeldung | ✅ Frage der Art `credential` geht an `answers.credential` des Laufs; beantwortet der Lauf keine, antwortet der Helper nichts und git fragt über Askpass; Ablehnen = `quit` (`sign_ins/helper.rs`, `command-runner-host.service.ts`, `git-process-prompt.service.ts`) |
| Refresh-Token abgelehnt oder Schlüsselbund-Eintrag fehlt | ✅ Origin gilt als abgemeldet, der nächste Lauf fragt neu (`sign_ins/mod.rs`, `sign_ins/store.rs`) |
| Anbieter beim Erneuern nicht erreichbar | ✅ Anmeldung bleibt, der Lauf bekommt kein Token (`sign_ins/mod.rs`) |
| Kein Schlüsselbund (Linux ohne Secret Service) | ✅ Anmeldung nur bis zum Beenden, im Dialog gesagt (`sign_ins/store.rs`) |
| git älter als 2.31 | ✅ kein Helper; Fragen kommen über Askpass |

### 4.2 Testen

| Schicht | Wie |
|---|---|
| `shared/` | reine Unit-Tests, kein Framework (Regel: `shared/domain` und `shared/support` importieren weder Angular noch RxJS) |
| `platform/` | Rust-seitig getestet (Datenbank, PTY, Prozesse, Command-Runner, Layout-Parser); die TypeScript-Seite ist eine dünne `invoke`-Schicht — getestet ist dort nur, was eigene Logik hat (`fromTauriListener`: Abmelden vor der asynchronen Registrierung) |
| `core/terminal/` | Unit-Tests gegen xterm im Headless-Modus: Byte-Roundtrip, Resize, Flow-Control-Acks, Alt-Screen-Erkennung. Keine Tauri-Abhängigkeit — PTY als Stub |
| `core/session/` | der Schwerpunkt: Kommandozeilen-Modell und OSC-Interpretation gegen aufgezeichnete Byteströme (bash, zsh, pwsh, mit und ohne Integration, mit Kontextwechsel). Jeder Degradationspfad aus der Tabelle oben ist ein Test. Regel 4.4: ein Test, der zeigt, dass bei Unsicherheit *nichts* geschrieben wird |
| `core/workbench/` | Layoutbaum und Serializer als reine Logik; Feature-Host mit Fake-Features (aktivieren, deaktivieren, fehlschlagen); Terminal-Aktionen Ende-zu-Ende (`ActionFired` → Wirkung, durch den echten Bus, `ActionHandlers` und `GridListService`); Drag-Verhalten von Tabs, Workspaces und Panes über echte `window`-Events |
| `core/api/` | Bindungszustände und Schreibschutz: verspätete Antwort nach Fokuswechsel darf nicht schreiben |
| `features/` | gegen eine gestubbte API und Stub-Plattformdienste; ein Deaktivierungstest je Feature |
| `bootstrap/` | ein Start-Test: Deklarationsphase über das Manifest — keine doppelten Feature- oder Aktions-IDs, keine kollidierenden Settings-Pfade, keine Aktion ohne Handler |

Konstruktor-Injektion überall außer `bootstrap/`, damit Tests ohne
Angular-`TestBed` auskommen, wo es geht. `vi.mock` auf eine Quelle ist ein Geruch — sie gehört injiziert (3.1);
für Senken (`Logger`, `ErrorReporter`) bleibt er erlaubt.

**Umbauen heißt: erst festhalten, dann ändern.** Vor einem Umbau ohne
Verhaltensänderung stehen Tests, die das Verhalten von außen festschreiben —
über die Einstiegspunkte, die der Umbau nicht anfasst (die Methoden, die ein
Template ruft; `ActionFired`; die öffentliche Oberfläche eines Service), nie
über den Weg dorthin (welche Nachricht publiziert wird, welcher Reducer läuft).
Sie laufen grün gegen den alten Code und mit unveränderten Assertions gegen den
neuen. Ob sie etwas taugen, zeigt eine Mutationsprobe: ein absichtlich
eingebauter Defekt muss mindestens einen Test rot machen — sonst fehlt genau
dieser Test. Seltsames, aber bestehendes Verhalten wird mit festgehalten und
benannt, nicht stillschweigend „mitkorrigiert"; ein echter Fehler wird danach
als eigener Schritt behoben.

Die Specs laufen JIT ohne den Angular-Compiler: Komponenten werden mit `new`
in `TestBed.runInInjectionContext` gebaut; ein Signal-Input wird über seinen
Signal-Knoten gesetzt, weil `fixture.setInput` dafür nicht greift.

---

## 5. Der Aktionskatalog

Aktionen sind die gemeinsame Sprache: ausgelöst per Keybinding,
Menü, Palette und CLI. Eine Aktion wird an vielen Orten gebraucht —
Handler, Menü-Labels, Palette, CLI (`cli.rs`), Default-Konfiguration je OS,
Doku —, und jeder Ort, der sie selbst aufschreibt, kann für sich abdriften.

**Eine Definition, alles andere abgeleitet.** Eine Core-Aktion steht genau
einmal, in `core/workbench/actions/catalog.ts`:

```ts
defineAction({
  name: "new_tab",
  label: "New Tab",
  description: "Open a new terminal tab",
  defaultKeys: {
    default: [{ combo: "Ctrl+T", always: true }],   // Windows und Linux
    macos: [{ combo: "Command+T", always: true }],  // nur wo es abweicht
  },
}),
```

`name` ist der Bezeichner überall (Config, CLI, Handler), `label` der
Anzeigename, `description` der Text für `cogno action list` und die Doku.
`defaultKeys` trägt je Keybinding die Flags `always` (feuert auch bei
fokussiertem Terminal) und `performable` (verbraucht die Taste nur, wenn die
Aktion etwas getan hat); `default` gilt für Windows und Linux, `macos`
überschreibt nur die Abweichung. Eine Aktion ohne `defaultKeys` ist zulässig.
Ob eine Aktion ein Zielterminal braucht, steht nicht in der Definition,
sondern im Handler (siehe unten).

Eine `keybind`-Zeile hat die Form `[trigger:]*combo[>combo...]=action[:arg...]`.
Das Argument reicht bis zum Zeilenende und darf jedes Zeichen enthalten
(`send_text:FOO=1 npm test\r`); Zeilen derselben Aktion mit verschiedenen
Argumenten sind eigene Bindings.

Zwei Quellen, ein Katalog:

- **Core-Aktionen** definiert die Workbench mit `defineAction` in
  `core/workbench/actions/catalog.ts`. `CoreActionName` ist die Union ihrer
  `name`-Literale.
- **Feature-Aktionen** deklariert jedes Feature in seinem Manifest, mit
  demselben `defineAction` wie Core: Name, Label, Beschreibung und
  Default-Keybindings. Das sind die Aktion, die sein Panel nach vorn holt
  (`panel.open`), und seine eigenen (`actions`). Für den Nutzer gibt es keinen
  Unterschied zu einer Core-Aktion: Default-Config, Referenz, Palette und CLI
  führen beide in einer Liste. Ist das Feature aus, hat die Aktion keinen
  Handler; ihre Taste ist dann nicht gebunden und geht ans Terminal
  (`KeybindService` fragt `ActionHandlers.handles`).

`defineAction` und der Typ liegen in `shared/`, weil Features ihn brauchen.
Der Katalog in der Workbench hat zwei Mengen, nicht eine:

- **`known`** — alle Definitionen, Core und Feature, registriert in der
  Deklarationsphase des Feature-Hosts (6.1) unabhängig vom Modus. Daraus
  kommen der Typ `ActionName`, der Codegen, die Config-Validierung der
  `keybind`-Zeilen und die Antwort „unbekannt".
- **`active`** — die Teilmenge mit registriertem Handler: Core-Aktionen
  immer, Feature-Aktionen nur, solange das Feature aktiv ist. Nur `active`
  bewirkt etwas. Die Palette listet `known` (eine Aktion eines ausgeschalteten
  Features steht dort und tut nichts); das native Menü zeigt die Einträge
  ausgeschalteter Features deaktiviert.

Damit antwortet `cogno action run` dreistufig: nicht in `known` → „unbekannte
Aktion"; in `known`, nicht in `active` → „Feature *x* ist nicht aktiv";
sonst ausführen. Der Start-Test „keine Aktion ohne Handler" prüft
`known` minus `active` gegen die Menge der ausgeschalteten Features: was
übrig bleibt, ist tot.

| Ableitung | Wie |
|---|---|
| Typ `CoreActionName` | Union aus dem `as const`-Katalog (`core/workbench/actions/catalog.ts`), nicht aus dem Laufzeit-Katalog (6.1); ein Tippfehler in `actions.handle("…")` ist ein Compile-Fehler. Der allgemeine `ActionName` ist `string`, weil Feature-Namen erst zur Laufzeit dazukommen |
| Handler | Registrierung gegen den Namen (`actions.handle("new_tab", …)`) statt `switch` auf Strings, genau ein Handler je Aktion; eine Core-Aktion ohne Handler meldet der Start (`unhandledCoreActions`). Feature-Aktionen melden ihren Handler für die Dauer der Aktivierung am selben Ort an (`handleWhileActive`) |
| Beschriftung | überall `actionLabel(name)`: das `label` aus dem Katalog, und für eine Aktion ohne Label (Feature-Aktionen sind nur Namen) der Name in Worten. Kein Menü wiederholt einen Text von Hand |
| Palette | listet `known` unter der Beschriftung, mit dem Keybinding-Hint aus der Keybind-Konfiguration; gefunden wird über Beschriftung **und** Namen („Settings" ist `open_config`) |
| natives Menü, Hamburger, Kontextmenüs | feuern Katalog-Aktionen. **Wo ein Eintrag steht, bestimmt das Menü**, nicht die Aktion — der Katalog hat bewusst kein `menu`-Feld, weil dieselbe Aktion in mehreren Menüs an verschiedenen Stellen stehen darf |
| CLI | Codegen zur Build-Zeit → `actions.generated.rs` (Namen + Beschreibungen), damit `cogno action list` offline funktioniert |
| Default-Keybindings | Teil der generierten Default-Konfiguration, siehe unten |
| Doku | Codegen → `docs/actions.md`, analog zu Zod `.describe()` bei den Settings |
| Config-Validierung | das Schema prüft die Form einer `keybind`-Zeile; ob ihr Aktionsname deklariert ist, prüft `ConfigBootstrapAdapter` gegen `known` und meldet es als Config-Warnung mit Zeile und Name. Dort und nicht im Config-Reader, weil `infrastructure/` den Katalog nicht kennen darf |
| CLI | Rust kennt die Mengen `dispatched` und `inactive` (`set_runnable_actions`) und beantwortet `cogno action run` aus einem Terminal damit dreistufig, über den Host, der das Terminal führt |

**Vom Auslöser zum Handler, vom Handler zur Wirkung.** Alle Auslöser —
Keybinding, Palette, natives Menü, Hamburger, Kontextmenü eines Terminals,
CLI — feuern dasselbe `ActionFired`; `ActionHandlers` hat darauf das eine Abo
und ruft den registrierten Handler. Das ist der Bus-Teil, weil die Auslöser
einander und den Handler nicht kennen. Ab dem Handler gibt es keinen Bus mehr:
er ruft die Workbench oder die Sitzung direkt auf
(`grid.split(id, "vertical", "r")`, `host.runEditorAction("clearLine")`) und
meldet mit `false`, wenn er nichts getan hat, damit ein `performable`-Keybinding
zum Terminal durchfällt.

Eine Aktion, die ein Terminal braucht, läuft auf dem, das sie **nennt**
(`ActionFired.terminalId` — das Kontextmenü eines Panes), sonst auf dem
fokussierten. Ein Keybinding kann das Ziel weiten: `broadcast:` trifft jede
lebende Sitzung des Fensters, `workspace:` jedes Terminal des angezeigten
Workspace. Layout-Aktionen (Split, Pane-Wechsel, Maximieren) werden
abgelehnt, wenn das Pane nicht im sichtbaren Tab liegt; Sitzungs-Aktionen
(Paste, Clear, Editor-Aktionen, Copy/Cut) brauchen nur eine lebende Sitzung;
Aktionen auf der Shell selbst (`send_text`, `terminate_processes`) brauchen
eine laufende — ein wiederhergestelltes Pane hat bis zum ersten Anzeigen keine.
Das Kontextmenü ist damit ein Auslöser wie jeder andere und kennt keine
eigenen Nachrichten.

Durchnummerierte Aktionen (`open_shell_1..9`, `select_tab_1..9`,
`select_workspace_1..9`) entstehen im Katalog aus einer Liste (`SLOTS`); die
Handler iterieren dieselbe Liste.

Der Codegen (`scripts/generate-actions.ts`) läuft über dieselbe statische
Feature-Liste aus `bootstrap/`, kennt also auch Feature-Aktionen. CI prüft,
dass die generierten Dateien aktuell sind — sonst driftet es doch, nur auf
andere Art.

**Schreiben.** Die Datei ist die Wahrheit, auch für das, was die Oberfläche
umschaltet. Dafür gibt es genau einen Weg: `ConfigService.update(entries)`.
Er nimmt Dot-Pfade mit Werten, prüft jeden gegen dasselbe Zod-Schema, mit dem gelesen wird —
unbekannter Schlüssel oder falscher Typ lehnt den ganzen Aufruf ab, nichts
wird geschrieben — und ändert dann **nur die betroffenen Zeilen**
(`config-line-editor.ts`): eine vorhandene Zeile wird ersetzt, eine neue
neben ihre nächsten Verwandten gesetzt, Kommentare und Reihenfolge bleiben.
Danach liest er neu. Es schreiben nur das Settings-Panel und ein Agent über
`cogno mcp` (2.1); Features lesen die
Config über `ApplicationConfigurationPort` und schreiben sie nicht. Eine
zweite Wahrheit neben der Datei (ein Schalter im Speicher, der beim
Neustart vergisst) gibt es nicht mehr. CLI-Overrides
(`--config-set`) wirken nur beim Lesen und werden nie persistiert.

**Das Settings-Panel** (`core/workbench/settings/`) ist die Oberfläche
dazu: ein Eintrag unten in der Seitenleiste, Workbench und kein Feature,
Aktion `open_settings` (`Cmd+,`). Mit einem Top-Level-Schlüssel als Argument
(`open_settings notification`) öffnet die Aktion das Panel im Abschnitt
dieses Schlüssels; so springt ein Feature über den `ActionDispatcher` zu
seinen Einstellungen, statt eine zweite Oberfläche dafür zu bauen (das
Zahnrad der Benachrichtigungsübersicht). Es rendert sich vollständig aus dem
Schema: `config-schema-walker.ts` liest je Setting Schlüssel, Abschnitt,
Beschreibung (`.describe()`), Steuerelement (aus der Zod-Definition) und
Default (aus `composeDefaultSettings`, 5.1); der Doku-Generator liest
dieselben Descriptoren. Abschnitte folgen einer Konvention statt einer
Liste: Jeder Top-Level-Schlüssel, der Gruppe, Map oder Liste ist, ist ein
Abschnitt mit dem Namen seines Schlüssels (`.meta({ title })` nur, wo der
Name falsch läse, etwa „App UI"), in der Reihenfolge des Schemas;
einzelne Werte stehen unter „General". Ein neues Setting oder ein neuer
Top-Level-Schlüssel, auch eines Features, erscheint damit im Panel und in
der Referenz, ohne dass jemand eines von beiden anfasst. Was das Panel
nicht editiert — Maps mit frei gewählten Namen (Shell- und Prompt-Profile)
und additive Listen wie `keybind` — zeigt es als eine Zeile mit „Edit in
config file" (`open_config`). Additiv ist eine Liste durch die Markierung
`ADDITIVE_LIST` an ihrem Schema; der Leser hängt ihre Zeilen dann an die
Defaults an, statt sie zu ersetzen, ohne den Schlüssel beim Namen zu
kennen. Die Werte kommen aus `config$`,
„geändert" aus den Schlüsseln der Nutzerdatei (`userKeys$`), Reset nimmt
die Zeile wieder heraus.

Was ein Feature einstellt, das kein Config-Schlüssel ist - etwas, das es
anderswo ändert, etwa den Eintrag von Cogno als MCP-Server in einem
Coding-Agent (3.2) -, bringt es als `settingsBlocks` mit (`core/api`):
Komponenten. Der `FeatureHost` stellt sie unter den Konfigurationspfad der
Seitenleiste des Features (`getActiveSettingsBlocks`), nur solange das
Feature aktiv ist; das Panel zeigt sie unter dem letzten Block mit Settings
dieses Pfads (`placeSettingsBlocks`). Ein Block lebt eine Öffnung der
Settings lang (`MountedSettingsBlocks`): Das Panel erzeugt ihn einmal und
hängt nur sein Element um oder nimmt es heraus, solange seine Settings nicht
zu sehen sind (anderer Abschnitt, Suche). Was er einmal je Öffnung fragt,
fragt er einmal; was er begonnen hat, bricht er ab, wenn die Settings
schließen. Das Panel kennt die Blöcke
nur als Typ, wie die Seitenleiste die Panels; was sie zeigen und ändern, ist
Sache des Features. Damit alle diese Blöcke gleich aussehen, bauen sie auf
`SettingsEntriesComponent` und `SettingsEntryComponent` (`shared/ui`):
Titel, ein Satz, je Eintrag Name, Stand und Knopf.

**Der erste Start** (`core/workbench/welcome/`): Fehlt die Config-Datei,
füllt der Willkommensbildschirm die Kopie der Defaults, bevor sie
geschrieben wird. `ConfigService` kennt dafür nur den Haken `firstStart`
in seinen Ladeoptionen und schreibt nichts, solange er läuft;
`ConfigBootstrapAdapter` füllt ihn mit dem `WelcomeService`, nur beim
ersten Laden des Fensters (eine zur Laufzeit gelöschte Datei wird wie
bisher mit den Defaults neu geschrieben). Gefragt werden Theme (siehe
unten), Shells (`ShellConfigurator.detect`, nur die
gewählten werden Profile, die Default-Shell zuerst), unter Linux und
Windows die Tastenkürzel und `general.update_check`. „Like a terminal“ hängt `keybind`-Zeilen an
(`terminal-shortcuts.ts`), die Cognos Aktionen auf Ctrl+Shift verschieben,
damit die Shell die Ctrl-Tasten behält; der Writer schreibt von `keybind`
nur die Zeilen nach den Defaults. Der Bildschirm füllt das
Fenster unter der Titelleiste und hat keinen Ausweg: Jeder Schritt beginnt
mit der Antwort, die die meisten wollen (Cogno-Look, alle Shells,
Tastenkürzel wie in einer App, Update-Prüfung an). Bis er fertig ist, gibt es kein
`ConfigLoaded`, also keine Datenbank, keine Sitzung und kein Terminal.
Bestehende Installationen sehen ihn nie.

**Themes**: Ein Theme ist ein Satz Defaults, gewählt mit `color.theme`
(Default `cogno`). `core/infrastructure/config/themes.ts` ist die eine Liste;
`themeSettings` macht aus einem Theme die Zeilen, die es vorgibt (`color.*`
und die Farben von Cursor, Auswahl und Scrollbar). Das erste Theme ist Cognos
eigener Look und liest seine Farben aus den Default-Settings (5.1), statt sie
zu wiederholen. Beim Laden legt der `ConfigService` die Zeilen des gewählten
Themes über die Defaults und darüber die Datei des Nutzers: Eine eigene
Farbzeile ersetzt die des Themes, und ohne sie gilt das Theme. In der Datei
steht also nur `color.theme = paper`, nicht die Farben, und eine geänderte
Palette erreicht jeden, der das Theme gewählt hat. Das Settings-Panel zeigt
als Default einer solchen Zeile den Wert des Themes, „Reset" führt dorthin
zurück. `ThemePickerComponent` (`core/workbench/theme/`) zeigt die Kacheln,
im Willkommensbildschirm und oben im Abschnitt „Color" des Settings-Panels.

### 5.1 Die Default-Konfiguration

Die Defaults haben drei Teile — Werte, Beschreibungen, Keybindings — und
drei Sichten, eine Datei je OS mit denselben Settings und eigenen
Keybindings. Von Hand geschrieben, hätte jeder Teil eine eigene Quelle und
jede Datei könnte für sich abdriften.

Regel: **Quelle ist Code, Sicht ist eine vollständige generierte Datei pro
OS.**

- Settings: die Beschreibung in Zod (`.describe(…)`), der Wert aus einer
  Komposition, `composeDefaultSettings`: was Core besitzt, steht in
  `default-config-values.ts`, auch wo es vom OS abhängt; was ein Feature
  oder eine Notification-Quelle deklariert, bringt es selbst mit (Abschnitt 6).
  Generierte Default-Config, Referenz und Settings-Panel lesen dieselbe
  Komposition.
- Keybindings: in der Definition der Aktion, pro OS (`defaultKeys`) — bei
  Core-Aktionen im Katalog, bei Feature-Aktionen im Manifest. Eine Aktion ohne
  Default-Keybinding ist zulässig.
- Der Build generiert daraus `default_windows.config`, `default_macos.config`,
  `default_linux.config` — alle Settings mit ihrem Kommentar, alle Keybinds,
  nichts handgeschrieben. Der Rust-Teil lädt sie als
  Plattform-Defaults unter der Nutzerdatei.
- Der Nutzer sieht genau diese Datei: `cogno config show --defaults` und ein
  Menüpunkt „Default-Konfiguration öffnen" zeigen sie vollständig, zum
  Kopieren und Überschreiben. Was er sieht, kann nicht abdriften, weil es
  nichts anderes ist als die Quelle in anderer Form.

Prüfbar: `default_*.config` stehen im Repo als generierte Dateien mit
Kopfzeile, und CI schlägt fehl, wenn sie nicht zum Code passen.

Weil die Quelle der Code ist, kann die Datei keinen toten Eintrag enthalten —
und Totes ist dort auffindbar, wo es entsteht:

- Aktion ohne registrierten Handler: `known` minus `active` minus Aktionen ausgeschalteter Features, beim Start
  gemeldet.
- Keybind auf unbekannte Aktion: im Code ein Typfehler (Default-Keybindings
  stehen an der Aktion selbst), in der Datei des Nutzers eine Warnung beim
  Laden („Unknown action …"); die Zeile tut dann nichts.
- Setting ohne Leser: **wird heute nicht geprüft.** Ein Schlüssel kann in
  Schema, Default-Config und Referenz stehen und nichts bewirken. Eine
  Textsuche nach dem Schlüssel reicht dafür nicht, weil Features ihre
  Settings typisiert über ihr Manifest lesen (`featureSettingsOf`); es braucht
  eine Prüfung über die Typen. Einen gelesenen, aber wirkungslosen Schlüssel
  (`terminal.history.max_entries = 0`) findet ohnehin nur ein Test.

---

## 6. Was „Feature" heißt

Ein Feature besteht aus zwei Teilen, und nur aus diesen:

```
Manifest (<feature>.manifest.ts) - Daten, kein Angular
  id                                     // wie man es im Code findet: der Name seines Ordners unter src/features
  label                                  // wie es in der UI heißt: Panel, Menüeintrag, Abschnitt der Referenz
  mode: "on" | "off"                     // bis der Nutzer feature.<key>.mode setzt
  settings: { key, modeNote?, values? }  // key: wie es in der Config heißt (feature.<key>); eigene Settings je mit Schema und Default
  panel: { icon, order, open }           // genau eines; open ist die Aktion, die es nach vorn holt
  actions?                               // eigene Aktionen: Name, Label, Beschreibung, Default-Keybindings
  notificationSources?                   // Quellen und Ereignisse für notification.source.<id>

Code (<feature>.feature.ts) - implementFeature(manifest, { ... })
  panel: { component, createLifecycle? }    // component lädt das Panel, wenn es gebraucht wird
  actions?: { <name>: (injector) => handler }  // ein Handler je deklarierter Aktion
  settingsBlocks?                            // im Settings-Panel unter den eigenen Settings, nur solange aktiv
```

Ein Feature hat drei Namen, jeder für einen Zweck, alle im Manifest: die
**Id** für den Code (gleich dem Ordnernamen, ein Test hält das), das **Label**
für die UI, den **Settings-Schlüssel** für die Config. Id und Schlüssel dürfen
sich unterscheiden (`terminal-search` und `search`): Der Schlüssel steht in den
Config-Dateien der Nutzer und bleibt deshalb, wie er ist. Alles, was die App
über ein Panel behält, geht über die Id; das Label wird nur angezeigt.

Das **Manifest** hält, was ohne Start des Features bekannt sein muss: daraus
entstehen Config-Schema, Default-Config, Referenz, Palette und CLI. Es
importiert kein Angular und keinen Code des Features (`lint:architecture`),
damit die Generatoren es lesen können. Der **Code** ist, was das Feature tut.
`implementFeature` prüft zur Compile-Zeit, dass beide zusammenpassen: Ein
fehlender Handler kompiliert nicht. Jedes Feature hat ein Panel: Ein Feature
ohne Panel gibt es heute nicht, also auch keinen Zweig dafür. Namen stehen
einmal, im Manifest, als Literale (`defineManifest`); niemand wiederholt sie
als Text.

**Ein Feature ist abgeschlossen.** Ein neues Feature kostet außerhalb seines
Ordners genau einen Eintrag: in `bootstrap/features.ts`, der das Manifest
nennt und sagt, wie der Code geladen wird. Core nennt kein Feature: keinen
Aktionsnamen, keinen Settings-Schlüssel, keinen Default. Zwei Prüfungen
halten das: Core importiert kein Manifest (`lint:architecture`), und kein
Name aus einem Manifest — Aktionsname oder `feature.<key>` — steht als Text
in `src/core`, `src/shared` oder `src/platform` (`lint:feature-names`,
`scripts/check-core-names-no-feature.ts`).

Braucht Core etwas, das ein Feature zeigt, sagt er den Wunsch und nennt
niemanden: Der Blockfilter eines Terminals meldet die Suche an
(`TerminalSearchApi.terminalSearchPanelRequest$`), die Glocke eines Terminals
die Meldungen (`NotificationCenterPort.overviewRequested$`). Das Feature, das
darauf hört, holt sein eigenes Panel nach vorn
(`SideMenuFeatureHandleContract.open`). Ist es aus, geschieht nichts. Ebenso
der Willkommens-Dialog: Welche Taste eine Aktion bekommt, wenn der Nutzer
„wie ein Terminal" arbeitet, sagt die Aktion selbst
(`defaultKeys.terminal`); der Dialog baut seine Tabelle aus allen Aktionen,
die eine nennen.

**Workspaces sind Core, ihre Verwaltung ist ein Feature.** Ein Workspace ist
wie Pane und Tab Teil des Layouts: Es gibt ihn, er wird gewählt
(`select_workspace_*`), gespeichert und wiederhergestellt, auch wenn kein
Feature an ist (`core/workbench/workspace/`). Das Panel, das Workspaces
anlegt, umbenennt, ordnet, schließt und löscht, ist das Feature
`features/workspace-manager/`. Es sieht die Workspaces nur über
`WorkspacesPort` (`core/api/`); der Adapter in `api-adapters/` liefert je
Workspace, was ein Verwalter zeigt (Badge, Tastenkürzel, ob er fest steht,
ob er zu speichern ist), und fragt selbst nach, bevor er einen Workspace mit
beschäftigten Terminals schließt oder löscht. Sein Config-Schlüssel bleibt
`feature.workspace`.

**Kein Feature ist Pro.** Der Client kennt keine Bezahlung: kein Feld, kein
Abzeichen, keine Prüfung. Kosten soll nur, was auf dem eigenen Server Kosten
verursacht - das Relay `relay.cogno.rocks` (2.7.3). Rechner im selben Netz und
solche mit einem eigenen Relay bleiben frei. Eine Prüfung gibt es noch nicht
(während Alpha und Beta ist alles frei). Kommt sie, sitzt sie am Relay, das
je Rechner-ID fragt, ob sie darf: Was im Client geprüft wird, lässt sich bei
offenem Code umgehen.

`mode` ist der persistierte, per Hot-Reload wechselbare Produktzustand. Davon
getrennt hat die Runtime einen nicht persistierten Status:

```
inactive | active | failed
```

Aktivierung und Deaktivierung sind idempotent. Deaktivierung meldet alle
Contributions ab und gibt Subscriptions sowie Ressourcen frei. Schlägt die
Aktivierung fehl, bleibt `mode: "on"`; der Status wird `failed` und der Fehler
geht an den Error-Reporter. Einen Modus `hidden` gibt es nicht. Falls UI unabhängig von der
Aktivierung ausgeblendet werden soll, ist das eine Darstellungsoption des
Features und kein weiterer Modus.

Ein Feature besitzt seine Einstellungen, seine Contributions und seine UI.
Tabellen und Migrationen hat heute kein Feature: die Datenbank nutzt nur
Core, der seine Migrationen beim Öffnen selbst übergibt (`app.component.ts`).
Braucht ein Feature eine, gilt: Migrationen laufen unabhängig vom Modus, denn
Daten werden nicht abgeschaltet.

**Einstellungen** stehen unter `feature.<key>`. Der Schlüssel steht im
Manifest; er weicht bei einigen Features von der `id` ab und bleibt so, damit
bestehende Config-Dateien gelten. `mode` hat jedes Feature, `order` eines mit
Panel: beide ergänzt Core. Eigene Einstellungen deklariert das Manifest mit
Schema und Default zusammen, sodass keine ohne Default sein kann. Core setzt
daraus Schema und Defaults von `feature` zusammen
(`createFeatureConfigSchema`, `composeFeatureDefaults` in
`core/infrastructure/config/`), die Generatoren tun dasselbe. Ein Feature
liest seine Einstellungen typisiert über sein eigenes Manifest
(`featureSettingsOf(manifest, config)`); Core liest von einem Feature nur
`mode`. Die eine Ausnahme von „Feature-Einstellungen stehen unter
`feature.<key>`" sind die
Ereignisse einer Notification-Quelle: Sie stehen unter
`notification.source.<id>`, weil `notification` Core gehört und die
Quellen darunter **zusammengesetzt** sind, nicht gewusst — Core baut das
Schema aus den deklarierten Quellen (`createNotificationConfigSchema`),
die Doku-Generatoren tun dasselbe, und ein Ereignis einer nicht deklarierten
Quelle ist ein unbekannter Schlüssel wie jeder Tippfehler. Auch ihre
Defaults sind zusammengesetzt, nicht gewusst: Per Konvention ist jedes
Ereignis aus, bis der Nutzer es einschaltet; eigene Einstellungen eines
Ereignisses deklarieren Schema und Default zusammen
(`NotificationEventSettingContract`), sodass keines ohne Default sein kann.

Ob eine Meldung erscheint, entscheidet eine Stelle: Eine Meldung trägt ihr
Ereignis als Daten (`event: { source, id }`), der Dispatch prüft dessen
Schalter und gibt nur Durchgelassenes an Kanäle und Übersicht weiter. Kein
Sender liest Schalter; eine Meldung ohne Ereignis erscheint immer.

**Ein Feature steht für sich.** Es hängt von keinem anderen ab: kein
`requires`, kein Import eines anderen Features (`lint:architecture`). Was zwei
Features gemeinsam brauchen, gehört in Core und wird über `core/api/`
angeboten. So hat das Ausschalten eines Features nie eine Folge für ein
anderes.

Es gibt nur Erweiterungspunkte, die ein Feature nutzt. Notification-Kanäle
trägt keines bei: die drei Kanäle (App, Betriebssystem, Badge) gehören Core.

### 6.1 Der Feature-Host (`core/workbench/feature-host/`)

Abschnitt 6 sagt, was ein Feature *ist*; der Feature-Host ist der eine
Dienst, der damit *umgeht*: er hält die Feature-Liste, meldet
Contributions an und wieder ab und liest `mode` auch nach dem Start.
`bootstrap/features.ts` führt je Feature Manifest und Ladefunktion;
`bootstrap/main.ts` lädt den Code aller Features einmal, vor dem Start der
App, und übergibt dem Host die fertigen Features (Token `FEATURES`). So bleibt
der Host synchron, und die Generatoren lesen dieselbe Liste, ohne Code zu
laden.

Drei Aufgaben:

1. **Deklaration (statisch, immer).** Bekommt beim Start die Liste aus
   `bootstrap/` und registriert *vor* dem ersten Config-Lesen alles, was
   unabhängig vom Modus bekannt sein muss: IDs,
   **Manifeste** für das Settings-Schema (sonst kann die Config, in der `mode`
   steht, nicht validiert werden — das wäre ein Zirkel) und
   **Aktionsdefinitionen** (damit CLI und Palette Namen und Label kennen). Erst danach liest er `mode` und führt
   je Feature den Runtime-Status: `inactive ⇄ active`, dazu
   `inactive → failed`.
2. **Aktivierung (dynamisch, nur bei `mode: on`).** Jedes Feature für
   sich, in Listenreihenfolge. Aktivieren = die *aktiven* Contributions anmelden —
   Side-Menu-Panel (`SideMenuFeatureRegistrar`), **Aktions-Handler**
   (`ActionFeatureRegistrar`);
   Deaktivieren = abmelden, Subscriptions freigeben. Beides idempotent. Was
   ein Feature im Hintergrund tut, startet und stoppt es im `onModeChange`
   seines Side-Menu-Lifecycles, das beim Anmelden `on` und beim Abmelden
   `off` meldet. Was in Phase 1 registriert wurde, bleibt.

   Die Trennlinie: Phase 1 ist, was das Produkt über ein Feature *weiß*;
   Phase 2 ist, was das Feature *tut*. Eine Deklaration hat keine
   Seiteneffekte; Fehler in Phase 1 sind Startfehler (unten), alles, was
   zur Laufzeit fehlschlagen kann, ist Aktivierung.
3. **Hot-Reload.** Abonniert die Config; ändert sich `feature.<key>.mode`,
   aktiviert oder deaktiviert er. Schlägt Aktivierung fehl, bleibt
   `mode: "on"`, Status `failed`, und der Fehler geht an den
   Error-Reporter.

**Übergänge.** Der Host arbeitet als Abgleich: die Config liefert je
Feature den *gewünschten* Modus, der Host führt den *tatsächlichen* Status
und gleicht an. Der Abgleich ist synchron: Anmelden und Abmelden sind
synchron, also kann keine neue Config dazwischenkommen, und es gibt keine
Zwischenzustände. Dafür gelten vier Regeln:

1. **Aktivierung ist ganz oder gar nicht.** Der Host meldet die
   Contributions an. Das kann werfen, weil ein Side-Menu-Lifecycle dabei den
   Code des Features ausführt (`onModeChange("on")`). Dann meldet der Host
   alle Contributions in umgekehrter Reihenfolge ab, Status `failed` mit
   Grund. Es gibt keinen halb aktiven Zustand; ein Panel, das schon sichtbar
   war, verschwindet.
2. **Deaktivierung endet immer in `inactive`.** Der Host meldet die
   Contributions ab und gibt die Subscriptions frei. Wirft dabei der Code
   des Features (`onModeChange("off")`), meldet er den Fehler; der Status
   ist danach trotzdem `inactive`, nie `failed`.
3. **`failed` ist ein Endzustand bis zum Neustart.** Kein automatischer
   Wiederholungsversuch, kein Retry; `mode` bleibt `on`, die Config wird
   nicht angefasst. Bewusst einfach: ein Feature, dessen Aktivierung wirft,
   ist ein Fehler, den man behebt, nicht einer, den die App verwaltet.
4. **Der Status wird nicht persistiert.** Nach einem Neustart beginnt jedes
   Feature bei `inactive` und der Abgleich läuft neu. Persistiert ist nur
   `mode`, und der gehört dem Nutzer.

Damit ist jeder Übergang bestimmt:

```
inactive  --on, angemeldet------------------->  active
inactive  --on, Anmelden wirft--------------->  failed    (Contributions zurückgerollt)
active    --off------------------------------>  inactive  (immer, auch wenn Abmelden wirft)
failed    --Neustart------------------------->  inactive  (Status wird nicht persistiert)
```

**Deklarationsfehler sind Startfehler.** „Kann nicht fehlschlagen" gilt
für die einzelne Deklaration, nicht für die Menge: doppelte Feature-IDs,
doppelte Settings-Schlüssel
(`feature.git` zweimal), doppelte Aktionsnamen. Der Host prüft das in
Phase 1 vollständig, *bevor* er `mode` liest, und bricht bei einem Befund
den Start kontrolliert ab: die App startet mit leerem Feature-Satz, ohne
Feature-Panels im Menü, und meldet über den Error-Reporter jeden Konflikt
einzeln. Das ist
ein Programmierfehler, kein Laufzeitzustand — deshalb kein `failed` eines
einzelnen Features, sondern der Start-Test aus 4.2 in Produktionsform.

**Fehler einer Contribution** fängt der ab, der sie aufruft, und meldet sie
an den Error-Reporter; der Status des Features ändert sich dadurch nicht.
Einen Schutzschalter, der ein Feature nach wiederholten Fehlern abschaltet,
gibt es bewusst nicht. Der Autocomplete-Pfad schützt sich selbst: Timeout
und `rejected` je Suggestor, `matches()` geschützt
(`terminal-autocomplete.service.ts`).

**Autocomplete ist kein Feature.** Es gehört fest zu jeder Sitzung und liegt
vollständig in `core/session/autocomplete/`, samt den Befehls-Specs
(`spec-command/`). Suggestoren, die alle Sitzungen teilen, baut
`SharedSuggestors` einmal; ihre Fehler meldet die Session als Ereignis, die
Workbench macht daraus Benachrichtigungen (`AutocompleteIssueNotifier`).

Was er nicht ist: kein Ort für Feature-Wissen (er kennt Definitionen, keine
IDs), nicht der Ort der Contributions-Konsumenten (Aktionskatalog, Side-Menu,
Notification-Dispatch bleiben eigene Workbench-Dienste; er ruft nur deren
`register`/`unregister`), nicht `bootstrap/` (das übergibt die Liste und
geht; der Host lebt und hat Zustand).

Warum Workbench: die Konsumenten, bei denen er anmeldet, sind
Workbench-Dienste oder über `workbench → session` erreichbar; er rendert in
die Seitenleiste; er liest Config (`→ infrastructure`); er ist übergreifend
und zustandsbehaftet. Nach außen gibt er nur, was einen Abnehmer hat: die
Panels in ihrer Reihenfolge (natives Menü, Übernahme des Seitenleisten-
Zustands), die Manifeste, die Notification-Quellen und die Shell-Support-
Definitionen (Config-Bootstrap), die Settings-Blöcke der aktiven Features
(Settings-Panel) und `reconciled$`, das nach jedem Abgleich meldet (natives
Menü, `cogno action run`). Einen Strom aller Features mit Status
und Modus gibt es nicht: Niemand braucht ihn. Der Host reicht einem Feature
auch nichts hinein. Seine Settings liest ein Feature selbst, über
`ApplicationConfigurationPort` und sein Manifest.

---

## 7. Offene Punkte

| Was | Umfang |
|---|---|
| Anmeldungen in WSL-Shells und auf Windows (2.1) | Der Helper ist unter macOS mit echtem git geprüft; Windows, WSL und Linux brauchen einen echten Durchlauf. Eine Shell in einer WSL-Distro bekommt `git-credentials.gitconfig` noch nicht mit. |
| **`cogno-server` (2.7.4)** | Entwurf. Offen: der Hinweis auf ein Update für Nutzer, die Vorabversionen beziehen, denn ihr Cogno ist neuer als das, was der Server bekommt. |
| Deaktivierungstest je Feature (4.2) | fehlt für `git` und `process-info` |
| **Fenster, TS-Seite (Abschnitt 2.6)** | Rust routet über `WindowRegistry`; auf der TS-Seite fehlen `windowId` in Identität, Notification-Ziel, `side_menu_state` und Workspace-Zustand sowie `window.reveal(windowId, target)` in `platform/`. |
| `platform`-Quellen zu injectable Klassen (3.1) | `keyboard-layout.loader.spec.ts` ersetzt `@cogno/platform/keyboard-layout` noch per `vi.mock`. |
| **Relay-Server (2.7.3)** | `relay.cogno.rocks` muss aufgesetzt werden; bis dahin koppeln und verbinden sich Rechner nur im lokalen Netz, oder über ein Relay, das der Nutzer selbst einträgt. |

---

## 8. Nicht geplant

- Build-Zeit-Feature-Flags, mehrere Bundles
- Web-Worker- oder iframe-Isolation
- Umbenennung bestehender DB-Tabellen
- Protokoll-Operationen ohne Konsumenten
- Pane in ein anderes Fenster verschieben: von 2.6 getragen (Snapshot + PTY-Übernahme), aber nicht gebaut
- Shells, die am Desktop das Beenden von Cogno überleben: Der Host läuft in der App (2.7.1)
- Rechner erreichen, auf denen weder die App noch `cogno-server` läuft (kein `ssh`): Verbindungen nimmt nur einer von beiden an (2.7.3, 2.7.4)
- `cogno-server` für macOS, Windows und Prozessoren mit 32 Bit
- Feature-Funktionen in einer Sitzung, in der der Nutzer selbst `ssh` tippt: `boundSession.run` gibt es dort nicht, also kein Git-Panel, keine Prozess-Info, keine Agent-Erkennung. Dafür gibt es Sitzungen auf einem Host (2.7).
