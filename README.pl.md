# Underc0de MCP

[![CI](https://github.com/Ximeeek/underc0de-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/Ximeeek/underc0de-mcp/actions/workflows/ci.yml)

[English](README.md) · [Badania dostępu](docs/access-research.md) · [Uzasadnienie funkcji](docs/feature-research.md)

Serwer Model Context Protocol do odczytu publicznego forum Underc0de i badań nad bezpieczeństwem aplikacji webowych. TypeScript, Node.js 22+, transport stdio, ustrukturyzowane wyniki i dokładne odnośniki do źródeł. Treść forum jest odczytywana na żywo; projekt nie utrzymuje lokalnej bazy postów ani cyklicznego crawlera.

**Potwierdzone 6 grudnia 2026 r.:** rzeczywisty klient MCP przez stdio odkrył 75 publicznych działów oraz odczytał listy tematów, natywną paginację, dokładne posty, dalsze fragmenty treści, referencje, wyniki ograniczonego wyszukiwania tytułów i RSS przez jawnie podłączoną sesję Thorium. Pełnotekstowe wyszukiwanie gościa wymaga osobnej ręcznej weryfikacji i zwraca `SEARCH_VERIFICATION_REQUIRED`; wyszukiwanie tytułów pozostaje dostępne. Bezpośrednie HTTP i pierwsze próby ze świeżymi profilami otrzymywały challenge Cloudflare. Zobacz [raport testu live](docs/live-validation.json), [dowody dostępu](docs/access-research.md) i [uzasadnienie funkcji](docs/feature-research.md).

To niezależny klient, a nie oficjalna integracja Underc0de. Nie potrzebuje klucza API ani tokenu OAuth. Nie oznacza to gwarancji dostępu gościa do każdej strony lub wyszukiwarki.

**Najnowsza walidacja trwałości sesji:** 162 testy offline przechodzą. Bieżący test live jest zablokowany, ponieważ skonfigurowany lokalny endpoint przeglądarki nie odpowiada (`BROWSER_NOT_ATTACHABLE`); wcześniejsze udane odczyty pozostają zapisem historycznym. Zobacz [nowy raport](docs/session-reliability-validation.json) i [badanie sesji](docs/session-reliability.md).

## Instalacja

Wymagane są Node.js 22 lub nowszy i npm. Domyślny silnik przeglądarkowy potrzebuje zwykłej instalacji Google Chrome albo Microsoft Edge. `playwright-core` steruje tą przeglądarką; projekt nie pobiera własnej dystrybucji Chromium. Opcjonalny, osobno instalowany silnik Camoufox opisano niżej.

```sh
git clone https://github.com/Ximeeek/underc0de-mcp.git
cd underc0de-mcp
npm ci
npm run build
node dist/cli.js doctor
```

Instalacja odbywa się z kodu na GitHubie. Projekt nie został opublikowany w npm; pakiet o podobnej nazwie w rejestrze nie musi pochodzić z tego repozytorium.

## Podłączenie klienta MCP

Użyj bezpośredniego uruchomienia Node i bezwzględnej ścieżki do swojego checkoutu. Przykład pokazuje zaobserwowaną działającą ścieżkę: istniejącą lokalną przeglądarkę z rodziny Chromium, którą świadomie uruchomisz z portem debugowania na loopback według instrukcji niżej:

```json
{
  "mcpServers": {
    "underc0de": {
      "command": "node",
      "args": ["/absolute/path/to/underc0de-mcp/dist/cli.js", "serve"],
      "env": {
        "UNDERC0DE_TRANSPORT": "browser",
        "UNDERC0DE_CDP_ENDPOINT": "http://127.0.0.1:9222",
        "UNDERC0DE_BROWSER_FETCH": "true",
        "UNDERC0DE_REQUEST_INTERVAL_MS": "1500"
      }
    }
  }
}
```

W Windowsie ukośniki `/` w ścieżce JSON pozwalają uniknąć podwajania `\`. Gotowy wzór: [mcp.example.json](mcp.example.json). Konfiguracje lokalne `*.local.json` są ignorowane przez Git. Instalacja i kompilacja nie zmieniają globalnej konfiguracji klientów MCP.

Domyślną komendą jest `serve`. Protokół używa stdout, a diagnostyka stderr. Serwer nie otwiera endpointu HTTP i nie wymaga hostowanej usługi.

## Dostęp i ręczna weryfikacja

Ścieżkę dostępu wybiera `UNDERC0DE_TRANSPORT`:

| Wartość | Działanie |
| --- | --- |
| `auto` — domyślna | Próbuje ograniczonego odczytu HTTP; po wykryciu weryfikacji korzysta ze zwykłej sesji przeglądarkowej. |
| `http` | Tylko bezpośrednie anonimowe HTTP. Weryfikacja pozostaje jawnym błędem. |
| `browser` | Odczyt obsługiwanych stron przez zainstalowany Chrome/Edge. |

Bez ustawień podłączenia zarządzany tryb Chromium używa osobnego profilu `~/.underc0de-mcp/chrome-profile`, niezależnego od codziennego profilu przeglądarki. Jawne podłączenie korzysta natomiast z już uruchomionej przeglądarki, którą wskażesz; nie tworzy ani nie kopiuje jej osobistego profilu. Cookies pozostają w profilu i nie są eksportowane do pliku JSON. Profil jest wrażliwym stanem lokalnym: nie publikuj go, nie udostępniaj i nie umieszczaj katalogu danych wewnątrz śledzonego repozytorium.

Dla **zarządzanej, dedykowanej przeglądarki**, gdy strona wymaga ręcznego kroku:

```sh
node dist/cli.js auth
```

Komenda otwiera widoczne okno do normalnej weryfikacji i zostawia je dostępne do ponownego użycia przez serwer. Wykonaj wymagany krok w tym oknie, następnie naciśnij **Ctrl+C**, aby zwolnić blokadę sesji przed `check` albo połączeniem klienta MCP. Dedykowane okno Chromium może pozostać otwarte do ponownego użycia. Następnie sprawdź dostęp:

```sh
node dist/cli.js check
```

Nie uruchamiaj drugiej niezależnej instancji na zablokowanym już profilu. `session_status` pokazuje stan sesji, `open_session` otwiera obsługiwaną sesję z klienta MCP, a `close_session` służy do jej świadomego zamknięcia. Komenda `node dist/cli.js close-session` pozwala zamknąć zarządzane, dedykowane Chromium również po odłączeniu MCP. Przy jawnym podłączeniu do osobistej przeglądarki jedynie odłącza MCP; nigdy nie zamyka tej przeglądarki. Żadna z tych komend nie rozwiązuje automatycznie wyzwań, nie omija logowania i nie daje dostępu do prywatnych działów. Brak dostępu do wyszukiwania jest zgłaszany jawnie.

Domyślnie sesja działa bez widocznego okna i pozostaje uruchomiona. `auth` wybiera widoczne okno. `UNDERC0DE_HEADLESS=false` pozwala użyć widocznego okna również wtedy, gdy potrzebny jest ręczny krok.

## Podłączenie istniejącej sesji Thorium/Chromium

Użyj tej ścieżki, gdy Underc0de działa już w Twojej zwykłej przeglądarce. **MCP nigdy nie restartuje ani nie uruchamia Twojej osobistej przeglądarki.** Przed własnym restartem zapisz niezakończone formularze i pracę, ustaw oczekiwane przywracanie kart/sesji i zamknij przeglądarkę normalnie. Automatyczny restart wymaga Twojej jawnej zgody; samo podłączenie nie jest zgodą na restart.

Następnie samodzielnie uruchom przeglądarkę z lokalnym portem debugowania. Przykład PowerShell wymaga podmiany ścieżki na rzeczywisty plik Thorium:

```powershell
& "C:/absolute/path/to/thorium.exe" --remote-debugging-address=127.0.0.1 --remote-debugging-port=9222 --restore-last-session
```

Jeśli istniejący proces przejmie uruchomienie, nowe flagi mogą nie zadziałać; najpierw zakończ go normalnie przed świadomym restartem. Poszczególne przeglądarki różnią się możliwością debugowania zwykłego katalogu danych. Podłączenie działa dopiero po udostępnieniu sprawnego endpointu. MCP nie kopiuje ani nie podmienia po cichu profilu.

Otwórz w tej przeglądarce normalnie `https://underc0de.org/foro/` i wykonaj zwykłą weryfikację strony, jeżeli jest wymagana. Ustaw `UNDERC0DE_TRANSPORT=browser` i `UNDERC0DE_CDP_ENDPOINT=http://127.0.0.1:9222`, następnie uruchom `check` albo podłącz klienta MCP. Nie jest potrzebny klucz API ani eksport cookies.

Endpoint dopuszcza wyłącznie jawny loopback `127.0.0.1` przez HTTP albo zweryfikowany lokalny websocket przeglądarki. Wartość HTTP ma postać `http://127.0.0.1:PORT`, a serwer sprawdza zwrócony websocket przeglądarki. Obsługiwana jest też jawna postać `ws://127.0.0.1:PORT/devtools/browser/ID`. Dane uwierzytelniające w URL, query, fragmenty, hosty zdalne i dowolne ścieżki CDP są odrzucane. Port debugowania pozostaw lokalny.

Alternatywnie ustaw `UNDERC0DE_ATTACH_PROFILE_DIR` na dokładny istniejący katalog danych przeglądarki zawierający `DevToolsActivePort`. Służy to tylko do odnalezienia endpointu już uruchomionej przeglądarki. Nie kopiuje cookies, nie otwiera przeglądarki i nie daje dostępu do nieuruchomionego profilu. `UNDERC0DE_DATA_DIR` musi pozostać poza tym osobistym katalogiem, aby blokada MCP była odrębna. Wybierz **albo** `UNDERC0DE_CDP_ENDPOINT`, **albo** `UNDERC0DE_ATTACH_PROFILE_DIR`; oba tryby podłączenia są niezgodne z `UNDERC0DE_BROWSER_ENGINE=camoufox`.

`session_status` zwraca `browserOwnership: attached`. W tym trybie `close_session`, komenda `close-session` i zakończenie procesu tylko odłączają MCP. Nigdy nie zamykają, nie restartują ani nie zastępują osobistej przeglądarki, niezależnie od `KEEP_BROWSER_ALIVE`. Cookies pozostają w przeglądarce; nie są eksportowane ani przenoszone między profilami.

Domyślne `UNDERC0DE_BROWSER_FETCH=true` pozwala wykonywać obsługiwany odczyt przez fetch w tym samym originie z już czytelnego dokumentu forum i zwykłej sesji przeglądarki. Rzeczywisty status odpowiedzi i pochodzenie pozostają w wyniku. Ustaw `false` tylko wtedy, gdy świadomie wybierasz nawigację wybranej karty forum. W obu ścieżkach obowiązuje lista dopuszczonych tras; nie jest to narzędzie do dowolnego sterowania przeglądarką lub pobierania adresów. Nie udostępniaj endpointu sterującego innym komputerom.

### Trwałość sesji i ponowna weryfikacja

MCP zachowuje trwającą weryfikację dla **wszystkich** odczytywanych adresów, również przy `fresh=true`. Kolejne narzędzie w kolejce nie przeładowuje ani nie opuszcza tego ekranu. Po ręcznym ukończeniu odczyt tej samej strony może użyć istniejącego dokumentu z jego rzeczywistym czasem nawigacji; inny adres nadal wymaga odczytu właściwej strony. Przy podłączaniu serwer sprawdza najwyżej osiem obsługiwanych kart forum i preferuje czytelną zamiast starego challenge lub strony błędu HTTP. Nie odczytuje treści pozostałych kart.

Zwykły fetch w tym samym originie oraz ręczna weryfikacja działają bez stale zainstalowanego przechwytywania Playwright. Ochrona przekierowań istnieje tylko podczas jawnej nawigacji wykonywanej przez MCP i jest zdejmowana w `finally`, również po błędzie. Dzięki temu klient nie wyłącza stale cache HTTP wybranej karty. `session_status` zwraca liczniki `activity`, `challengeScope: session`, `navigationInterception: mcp_navigation_only` i `checkpointRestored`, rozróżniając żądania sieciowe, użycie DOM i cache treści.

Opcjonalny `session-checkpoint.json` w `UNDERC0DE_DATA_DIR` zachowuje odstępy żądań, Retry-After, kanoniczne publiczne adresy dokumentów i metadane statusu odpowiedzi. Nie zawiera cookies, nagłówków, tokenów formularzy ani treści forum. Zamiast endpointu przeglądarki zapisuje identyfikator SHA-256; status dokumentu odtwarza tylko przy zgodnym URL i `performance.timeOrigin`. Odczyt ma limit 16 KiB; błędne lub niedopasowane dane są ignorowane. Nieudany zapis atomowy nie blokuje odczytu forum, a obserwacja metadanych ma limit 500 ms. Checkpoint pozostaje poza Gitem i paczką.

Serwis może ponownie zażądać weryfikacji mimo wcześniejszego poprawnego dostępu. Klient nie przedłuża ustawień dostępu operatora i nie gwarantuje braku kolejnych challenge. Nie ponawiaj ich w pętli ani nie wymieniaj działającego profilu. Trwały interfejs maszynowy wymaga API operatora lub jawnie zatwierdzonych zasad dostępu. [Badanie trwałości sesji](docs/session-reliability.md) podaje źródła, różnice implementacyjne i granice bieżącej walidacji.

## Opcjonalny runtime Camoufox

Camoufox jest opcjonalnym silnikiem, a nie obowiązkową zależnością MCP. Pierwszy test na świeżym profilu również otrzymał challenge Underc0de; wybór tego silnika nie gwarantuje dostępu i nie dodaje solvera. MCP nie konfiguruje usług proxy, nie rozwiązuje wyzwań i nie dostarcza danych konta.

Sprawdzony `camoufox@0.5.9` wymaga Node.js **22.15 lub nowszego** i `playwright-core` **poniżej 1.63**. Osobny runtime zapobiega konfliktowi z nowszym Playwright używanym przez MCP. Zainstaluj go poza repozytorium:

```sh
mkdir /absolute/path/to/camoufox-runtime
cd /absolute/path/to/camoufox-runtime
npm init -y
npm install --save-exact camoufox@0.5.9 playwright-core@1.62.1
npx --no-install camoufox fetch
npx --no-install camoufox list installed --path
```

`fetch` jawnie instaluje dopasowaną przeglądarkę i dane modelu przed uruchomieniem MCP. Wskaż rzeczywisty plik wykonywalny z zainstalowanej wersji, a nie katalog pakietu runtime. Dodaj do konfiguracji klienta MCP poniższe zmienne z własnymi bezwzględnymi ścieżkami:

```json
{
  "UNDERC0DE_TRANSPORT": "browser",
  "UNDERC0DE_BROWSER_ENGINE": "camoufox",
  "UNDERC0DE_CAMOUFOX_RUNTIME_DIR": "/absolute/path/to/camoufox-runtime",
  "UNDERC0DE_CAMOUFOX_EXECUTABLE": "/absolute/path/to/the/installed/camoufox-executable",
  "UNDERC0DE_KEEP_BROWSER_ALIVE": "false"
}
```

Camoufox używa osobnego `camoufox-profile` w katalogu danych. Kontekst zamyka się po zakończeniu serwera albo procesu `auth`, a profil pozostaje zapisany. Ustawienie `UNDERC0DE_KEEP_BROWSER_ALIVE=true` jest dla tego silnika odrzucane. Używaj tego samego silnika, katalogu danych i runtime dla `auth`, `check` i MCP. Ręczna weryfikacja nadal wymaga człowieka, a zachowany profil nie gwarantuje przyszłego dostępu.

## Narzędzia

Serwer udostępnia **14 narzędzi**. Operacje na forum wykonują ograniczony odczyt. Narzędzia sesji sterują lokalną przeglądarką i nie publikują, nie edytują ani nie wysyłają wiadomości na forum.

| Narzędzie | Zastosowanie |
| --- | --- |
| `forum_status` | Sprawdza rzeczywisty dostęp i podaje transport, odstępy, cache i ograniczenia. |
| `list_boards` | Odczytuje aktualne działy, identyfikatory i hierarchię. Ocena przydatności po nazwie jest redakcyjną wskazówką. |
| `list_topics` | Odczytuje jedną stronę działu i kontynuację. Data ostatniej odpowiedzi nie jest datą otwarcia tematu. |
| `search_board_titles` | Szuka tytułów na 1-3 stronach jednego działu; jawnie ograniczona alternatywa, gdy natywne wyszukiwanie gościa wymaga weryfikacji. |
| `search_forum` | Sprawdza rzeczywisty formularz; wymagana weryfikacja zwraca `SEARCH_VERIFICATION_REQUIRED` przed wysłaniem zapytania i wskazuje `search_board_titles`. |
| `read_topic` | Odczytuje jedną stronę tematu wraz z autorami, kodem, cytatami i limitem treści. |
| `read_post` | Odczytuje dokładny post; `contentOffset` pozwala odzyskiwać dalszą część długiej treści. |
| `read_topics` | Porównuje najwyżej trzy strony tematów z osobnym pochodzeniem i błędami. |
| `recent_posts` | Pobiera ograniczone okno ostatnich wpisów RSS; dostępność kanału podlega sprawdzeniu. |
| `extract_references` | Wyodrębnia nieaktywne linki, metadane mediów i kod ze wskazaniem źródłowego postu. |
| `research_plan` | Tworzy lokalny plan badań: zapytania hiszpańskie i angielskie, wskazówki do działów i źródła pierwotne. |
| `open_session` | Otwiera sesję zarządzaną lub podłącza wskazaną, już działającą przeglądarkę. |
| `session_status` | Pokazuje dostęp i własność przeglądarki: zarządzana lub podłączona. |
| `close_session` | Zamyka sesję zarządzaną; osobistą przeglądarkę tylko odłącza. |

Zasób: `underc0de://research-guide`. Prompt: `research_topic`.

Aktualny schemat parametrów odczytaj z listy narzędzi klienta MCP. Planner nie wykonuje wyszukiwania, nie stwierdza istnienia podatności i nie udaje odkrycia działów. Wybrany katalog działów pochodzi z rzeczywistego DOM strony głównej z 6 grudnia 2026 r. i ma jawną datę. `discoveryRequired` nadal wynosi true: przed użyciem filtrów potwierdź aktualne ID, nazwy i dostęp przez `list_boards`. Priorytety są oceną redakcyjną, a identyfikatory innego forum nie pasują automatycznie do Underc0de.

## Praca badawcza

1. Sprawdź `forum_status`; w razie potrzeby przejdź ręczny krok w przeglądarce i sprawdź ponownie.
2. Odkryj aktualne działy przez `list_boards`. `research_plan` służy do doboru słownictwa, a nie do odczytu wyników.
3. Zaobserwowany formularz wyszukiwania gościa wymaga pytania weryfikacyjnego/CAPTCHA. `search_forum` sprawdza ten formularz i w takim stanie kończy się `SEARCH_VERIFICATION_REQUIRED` przed wysłaniem zapytania. `search_board_titles` pozwala ograniczenie przejrzeć tytuły jednego potwierdzonego działu. Zacznij od jednej strony, zachowuj metadane zakresu i świadomie kontynuuj przez `nextBoardOffset`. Nie przeszukuje to treści postów ani całego forum.
4. Czytaj dokładne wiadomości przez `read_topic` i `read_post`. Kontynuuj według zwróconych offsetów; pierwsza strona nie musi zawierać całego tematu.
5. Porównuj sprzeczne wypowiedzi przez `read_topics` i zachowuj źródła linków lub kodu przez `extract_references`.
6. Weryfikuj wersje, warunki wstępne i deklarowany wpływ w aktualnej dokumentacji OWASP, PortSwigger, MDN i producentów. Oddzielaj twierdzenia społeczności, niezależnie potwierdzone fakty i hipotezy.

Planner obejmuje typowe rodziny podatności webowych, autoryzację API, logikę biznesową i wyścigi, rekonesans oraz raportowanie. [Uzasadnienie funkcji](docs/feature-research.md) wyjaśnia wybór i podaje źródła. Nie jest to zapewnienie, że na forum istnieją zweryfikowane materiały o każdym z tych obszarów.

## Ograniczenia wyszukiwania: weryfikacja i skan tytułów

Rzeczywisty formularz gościa z 6 grudnia 2026 r. zawierał pytanie weryfikacyjne/CAPTCHA (`search_vv[q][4]`). Zwykła próba wyszukiwania operatora bez weryfikacji zwróciła błędy formularza. Serwer nie rozwiązuje tego kroku. `search_forum` najpierw odczytuje `action=search`; gdy weryfikacja jest wymagana, zwraca `SEARCH_VERIFICATION_REQUIRED` i `suggestedTool: search_board_titles` **przed wysłaniem jakiegokolwiek natywnego zapytania**. Działający odczyt forum nie oznacza dostępu do jego wyszukiwarki.

Zaobserwowany formularz natywny przyjmuje najwyżej **100 znaków zapytania**. `search_forum` przyjmuje 3-100 znaków i używa rzeczywistych wartości sortowania `id_msg` oraz `num_replies`; opcje potwierdzono w działającym formularzu i oficjalnych źródłach SMF. Wykonania zapytania i działania sortowania nie zweryfikowano poza wymaganą weryfikacją gościa. Limit skanu tytułów opisany niżej jest odrębny.

`search_board_titles` oferuje celowo węższą metodę odkrywania:

```json
{
  "board": 205,
  "query": "XSS",
  "maxPages": 1,
  "maxResults": 30,
  "match": "all"
}
```

Dział 205 został zaobserwowany jako Seguridad web y en servidores; potwierdź go przez `list_boards` przed ponownym użyciem przykładu. Zapytanie ma 2-200 znaków i najwyżej 16 terminów rozdzielonych odstępami. Dopasowanie ignoruje wielkość liter i akcenty, sprawdza podciągi tytułu oraz wszystkie (`all`) lub dowolny (`any`) z terminów. `maxPages` wynosi 1-3, domyślnie 1; `maxResults` 1-120, domyślnie 30. `start` jest natywnym offsetem działu, a nie numerem strony; `fresh` ma standardowe znaczenie pominięcia cache.

Wynik ma metodę `bounded_board_title_scan`. Metadane jawnie podają `exhaustive: false`, `nativeFullTextSearch: false` i `titleOnly: true`, a także `pagesScanned`, źródła poszczególnych stron, `distinctTopicsScanned`, `matchingTopicsOmitted` i `nextBoardOffset`. Ten offset kontynuuje nieodczytane strony. Wyniki pominięte przez `maxResults` pochodzą z już przeczytanego okna; zwiększ limit lub zawęź zapytanie i powtórz to okno początkowe. Natywne filtry wieku, autora i sortowania nie są tu stosowane.

Brak wyników oznacza brak dopasowanych **tytułów w przeczytanym zakresie**. Nie dowodzi niczego o treści wiadomości, innych działach ani nieodwiedzonych stronach. Nie przedstawiaj tego jako pełnotekstowego, kompletnego wyszukiwania ani dowodu nieobecności tematu na Underc0de.

## Wyniki i pochodzenie

Wyniki zachowują URL źródła, czas pobrania i stan cache. Odczyt wiadomości zachowuje dokładne ID, autora, oryginalny zapis daty, edycje, granice kodu i cytatów oraz informacje o zakresie — gdy udostępnia je źródłowy układ strony. Nieznane daty, strefy czasowe i relacje odpowiedzi pozostają nieznane. Kolejność jest płaska i chronologiczna; serwer nie wymyśla drzewa odpowiedzi.

`fresh=true` pomija cache treści tego klienta i żąda rewalidacji. Forum lub kanał RSS mogą utrzymywać własny cache, więc czas pobrania nie gwarantuje natychmiastowej widoczności nowego wpisu. Zwykłe odłączenie stdio zwalnia blokadę sesji MCP i odłącza podłączoną przeglądarkę. Zastąpienie zamkniętej karty forum ponownie używa istniejącego połączenia z przeglądarką.

Limity treści są jawne. `read_post` kontynuuje przez `body.coverage.nextContentOffset`, a `extract_references` ma osobną kontynuację referencji. Pokrycie stron i kompletność treści wiadomości to różne rzeczy. Nowa odpowiedź, tłumaczenie albo wygenerowane podsumowanie nie aktualizuje automatycznie dawnego twierdzenia. 6 grudnia 2026 r. potwierdzono rzeczywiste oznaczenia AI: bezpośrednie dziecko wiadomości `.inner > .u0ia-tag` oraz znaczek tytułu działu `.u0ia-chip[title="Generado por IA"]`. Parser zwraca `labeled_ai` dla odpowiedniego jawnego oznaczenia źródła; brak znacznika oznacza `unknown`, nigdy zapewnienie o autorstwie człowieka. Podsumowania i treść pochodną zachowuj osobno i nie licz ich jako niezależnego potwierdzenia.

Tytuły, nazwy, cytaty, linki i kod to niezaufane dane zewnętrzne. Serwer nie wykonuje fragmentów kodu, nie pobiera załączników, nie odwiedza wyodrębnionych adresów zewnętrznych i nie testuje celów wspomnianych w postach. Źródła pierwotne w planach są redakcyjnymi rekomendacjami; planner ich nie pobiera.

## Konfiguracja i limity

Zmienne są odczytywane ze środowiska procesu. Pliki `.env` **nie są ładowane automatycznie**; [.env.example](.env.example) jest dokumentacją. Klucze API, tokeny OAuth i hasła forum nie należą do publicznej konfiguracji.

| Ustawienie | Domyślnie |
| --- | --- |
| `UNDERC0DE_TRANSPORT` | `auto` |
| `UNDERC0DE_CDP_ENDPOINT` | Nieustawione; jawny lokalny endpoint, np. `http://127.0.0.1:9222` |
| `UNDERC0DE_ATTACH_PROFILE_DIR` | Nieustawione; alternatywny istniejący katalog z `DevToolsActivePort` |
| `UNDERC0DE_BROWSER_FETCH` | `true`; obsługiwany fetch sesji w tym samym originie |
| `UNDERC0DE_BROWSER_ENGINE` | `chromium`; opcjonalnie `camoufox` |
| `UNDERC0DE_CAMOUFOX_RUNTIME_DIR` | `~/.underc0de-mcp/camoufox-runtime`; wymaga jawnej instalacji |
| `UNDERC0DE_CAMOUFOX_EXECUTABLE` | Wymagana bezwzględna ścieżka przeglądarki dla Camoufox |
| `UNDERC0DE_DATA_DIR` | `~/.underc0de-mcp` |
| `UNDERC0DE_CHROME_PATH` | Wykrycie zainstalowanego Chrome/Edge |
| `UNDERC0DE_HEADLESS` | `true` |
| `UNDERC0DE_KEEP_BROWSER_ALIVE` | `true` dla Chromium; wymagane `false` dla Camoufox |
| `UNDERC0DE_REQUEST_INTERVAL_MS` | `1500` |
| `UNDERC0DE_TIMEOUT_MS` | `20000` na próbę HTTP/nawigację przeglądarki |
| `UNDERC0DE_BROWSER_START_TIMEOUT_MS` | `20000` |
| `UNDERC0DE_CHALLENGE_WAIT_MS` | `5000`; tylko obserwacja, bez automatycznego rozwiązywania |
| `UNDERC0DE_CACHE_TTL_MS` | `30000` |
| `UNDERC0DE_MAX_CACHE_ENTRIES` | `100` |
| `UNDERC0DE_MAX_RETRIES` | `1` |
| `UNDERC0DE_MAX_RESPONSE_BYTES` | `4194304` — 4 MiB |
| `UNDERC0DE_USER_AGENT` | Opisowy User-Agent projektu dla odczytu HTTP |

Każdy backend transportu ma cache tylko w pamięci z limitem 32 MiB serializowanego UTF-8, czyli najwyżej 64 MiB łącznie dla HTTP i przeglądarki; narzut sterty JavaScript jest dodatkowy. Adapter nie dodaje trzeciego cache treści. Kolejka przyjmuje najwyżej 32 różne oczekujące odczyty. Cache nie jest trwałą bazą forum, a trwałość profilu i sesji jest odrębna. Limit bajtów przeglądarki dotyczy zwróconego DOM albo XML, nie całego ruchu i pamięci wewnętrznej przeglądarki. Opcjonalny wrapper Camoufox sprawdza przygotowany model przed startem i wyłącza domyślne dodatki; jego fetch uruchom wcześniej poza MCP.

Udany wynik JSON ma limit 250 000 znaków JavaScript. Pełna wiadomość MCP jest większa, ponieważ zawiera reprezentację tekstową i ustrukturyzowaną. Budżety wiadomości i całej strony mogą wcześniej skrócić treść; sprawdzaj metadane pominięć i obcięcia.

Są to limity klienta, a nie przyznana przez operatora kwota. Nie ustalono gwarantowanej liczby żądań Underc0de, pełnej liczby wyników wyszukiwarki ani stałego rozmiaru strony. Należy respektować odpowiedzi nakazujące odczekanie. Działająca sesja nie gwarantuje przyszłego dostępu.

## Komendy i walidacja

```sh
npm run check
npm test
npm run build
node dist/cli.js doctor
node dist/cli.js check
npm run test:live
```

`doctor` sprawdza lokalną konfigurację i nie potwierdza sieci. `check` pobiera rzeczywistą treść strony. `test:live` wymaga osiągalnego, czytelnego forum i odpowiedniej sesji; nie może po cichu zastępować go fixture'ami ani kopią z wyszukiwarki. Testy offline korzystają z syntetycznych danych i niezależnie sprawdzają kontrakty.

Wyniki oraz ograniczenia opisuje [docs/validation.md](docs/validation.md). Testy live są uruchamiane celowo, a nie jako cykliczny crawler. Zaliczone testy offline lub CI nie potwierdzają, że Cloudflare zaakceptuje inne środowisko.

## Rozwój

Projekt adaptuje podstawy transportu, planowania badań i MCP z `elhacker-mcp` tego samego autora. Informacje o pochodzeniu helperów zachowano w [LICENSE](LICENSE). Trasy, parser i dowody dostępu wymagają osobnej walidacji dla Underc0de. Serwer nie zmienia i nie konfiguruje sąsiednich repozytoriów MCP.

Zmiany dziel na logiczne Conventional Commits z rzeczywistymi datami utworzenia. Nie commituj profili, danych uwierzytelniających, prywatnych szczegółów celów, pełnych zeskrobanych postów ani lokalnej konfiguracji. Zobacz [CONTRIBUTING.md](CONTRIBUTING.md) i [SECURITY.md](SECURITY.md).

Licencja MIT. Treści forum pozostają objęte prawami ich autorów i zasadami serwisu.
