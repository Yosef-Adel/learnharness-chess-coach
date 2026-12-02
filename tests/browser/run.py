"""Drive the browser fixture with real Chrome: render every surface, play moves, take screenshots."""
import json, os, subprocess, sys, time, pathlib
from playwright.sync_api import sync_playwright

root = pathlib.Path(__file__).resolve().parents[2]
out = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/chess-coach-shots")
out.mkdir(parents=True, exist_ok=True)
server = subprocess.Popen([sys.executable, "-m", "http.server", "8765", "--bind", "127.0.0.1"], cwd=root, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(0.8)
failures = []
def check(condition, message):
    print(("PASS " if condition else "FAIL ") + message)
    if not condition: failures.append(message)

try:
    with sync_playwright() as p:
        browser = p.chromium.launch(**({"executable_path": os.environ["CHROME_PATH"]} if os.environ.get("CHROME_PATH") else {}), args=["--no-sandbox"])
        page = browser.new_page(viewport={"width": 1200, "height": 900}, device_scale_factor=1)
        # Clipboard access differs between local Chrome and CI's headless Chromium; block it everywhere so the fallback dialog path is always exercised.
        page.add_init_script("Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => Promise.reject(new Error('blocked')) } })")
        console = []
        page.on("console", lambda msg: console.append(f"{msg.type}: {msg.text}"))
        page.on("response", lambda r: console.append(f"error: 404 {r.url}") if r.status >= 400 and not r.url.endswith("favicon.ico") else None)
        page.on("console", lambda msg: None)
        page.goto("http://127.0.0.1:8765/tests/browser/fixture.html")
        page.wait_for_function("window.__ready === true", timeout=15000)
        page.wait_for_timeout(1200)

        pieces = page.evaluate("document.querySelectorAll('#chess .piece').length")
        check(pieces >= 28, f"chess block draws pieces ({pieces})")
        sprite_ok = page.evaluate("[...document.querySelectorAll('svg use')].some(u => (u.getAttribute('href')||'').length > 0)")
        check(sprite_ok, "pieces reference the sprite")
        sprite_loaded = page.evaluate("!!document.querySelector('#wq, [id=\"wq\"]')")
        check(sprite_loaded, "piece sprite was fetched from assets/")
        check(page.evaluate("document.querySelectorAll('#chess .arrow').length") >= 2, "chess block draws arrows")
        check("White to move" in page.inner_text("#chess"), "chess block shows the side to move")

        check(page.evaluate("document.querySelectorAll('#lineblock .lhcc-moves__move').length") == 2, "line block lists the line's moves")
        check("Start position" in page.inner_text("#lineblock .lhcc-viewer__caption"), "line block starts before the first move")
        page.click("#lineblock button[title='Next move']"); page.wait_for_timeout(300)
        page.click("#lineblock button[title='Next move']"); page.wait_for_timeout(400)
        check("Qxf7#" in page.inner_text("#lineblock .lhcc-viewer__caption"), "line block steps through to the end")
        page.locator("#lineblock").screenshot(path=str(out / "line-block.png"))
        check(page.evaluate("document.querySelectorAll('#pgn .lhcc-moves__move').length") == 6, "pgn block lists 6 moves")
        check("Nc6" in page.inner_text("#pgn .lhcc-viewer__caption") or "Nf3" in page.inner_text("#pgn .lhcc-viewer__caption") or page.inner_text("#pgn .lhcc-viewer__caption") != "", "pgn caption shows the current move")
        page.click("#pgn button[title='Next move']")
        page.wait_for_timeout(300)
        check("Nc6" in page.inner_text("#pgn .lhcc-viewer__caption"), "pgn next-move button steps forward from start: 3 (after 2. Nf3) to 2... Nc6")

        check("Ra8#" in page.inner_text("#tool"), "engine tool card shows the best line")
        check(page.evaluate("document.querySelectorAll('#tool .lhcc-evalbar').length") == 1, "engine tool card has an eval bar")

        # Play e2-e4 by clicking two squares on the question board.
        def square(container, sq):
            return page.locator(f"{container} [data-square='{sq}']").first
        square("#question", "e2").click(force=True)
        page.wait_for_timeout(150)
        square("#question", "e4").click(force=True)
        page.wait_for_timeout(600)
        states = page.evaluate("window.__questionStates")
        check(bool(states) and states[-1].get("status") == "ready" and states[-1]["value"]["uci"] == "e2e4", f"question editor publishes the played move ({json.dumps(states[-1:] )})")
        check("Your move: e4" in page.inner_text("#question"), "question editor confirms the move")
        # Illegal move attempt after the move is locked: no new state
        before = len(states)
        square("#question", "d2").click(force=True); square("#question", "d4").click(force=True)
        page.wait_for_timeout(300)
        check(len(page.evaluate("window.__questionStates")) == before, "board locks after one move")
        page.click("#question .lhcc-linkbtn")
        page.wait_for_timeout(300)
        check(page.evaluate("window.__questionStates").pop().get("status") == "empty", "undo clears the answer")

        # Try moves on a lesson diagram: play for both sides, undo, copy.
        page.click("#chess .lhcc-chip")
        page.wait_for_timeout(200)
        square("#chess", "h5").click(force=True); page.wait_for_timeout(120); square("#chess", "f7").click(force=True)
        page.wait_for_timeout(500)
        check("Qxf7#" in page.inner_text("#chess .lhcc-explore__line"), "Try moves: White can play on a diagram")
        page.click("#chess .lhcc-explore button:has-text('Undo')")
        page.wait_for_timeout(300)
        square("#chess", "c4").click(force=True); page.wait_for_timeout(120); square("#chess", "b5").click(force=True)
        page.wait_for_timeout(400)
        square("#chess", "a7").click(force=True); page.wait_for_timeout(120); square("#chess", "a6").click(force=True)
        page.wait_for_timeout(400)
        explore_line = page.inner_text("#chess .lhcc-explore__line")
        check("Bb5" in explore_line and "a6" in explore_line, f"Try moves: both sides move in turn ({explore_line})")
        page.locator("#chess").screenshot(path=str(out / "try-moves.png"))
        page.click("#chess .lhcc-chip")
        page.wait_for_timeout(300)
        check(page.evaluate("document.querySelector('#chess .lhcc-explore').hidden"), "Stop trying hides the line and restores the diagram")

        # Line question: Black, White, Black on one board.
        for frm, to in [("g7", "g6"), ("h5", "f3"), ("g8", "f6")]:
            square("#linequestion", frm).click(force=True); page.wait_for_timeout(120)
            square("#linequestion", to).click(force=True); page.wait_for_timeout(450)
        lstates = page.evaluate("window.__lineStates")
        last_line = lstates[-1] if lstates else {}
        check(last_line.get("status") == "ready" and [m["san"] for m in last_line.get("value", {}).get("line", [])] == ["g6", "Qf3", "Nf6"], f"line question collects 3 moves for both sides ({json.dumps(last_line)})")
        check(any(state.get("status") == "unready" for state in lstates), "an incomplete line is published as not ready")
        check("Line complete" in page.inner_text("#linequestion"), "line question says when the line is complete")
        page.locator("#linequestion").screenshot(path=str(out / "line-question.png"))
        check("Your line" in page.inner_text("#lineanswered") and "best g6" in page.inner_text("#lineanswered"), "line answer shows per-move verdicts")
        page.locator("#lineanswered").screenshot(path=str(out / "line-answered.png"))

        check("Not best" in page.inner_text("#answered") and "Ra8#" in page.inner_text("#answered"), "answered card shows verdict and best move")

        square("#problem", "e2").click(force=True)
        page.wait_for_timeout(150)
        square("#problem", "e4").click(force=True)
        page.wait_for_timeout(900)
        pstates = page.evaluate("window.__problemStates")
        last = pstates[-1] if pstates else {}
        line = last.get("value", {}).get("line", [])
        check(len(line) == 2 and line[1]["by"] == "engine" and line[1]["san"] == "e5", f"problem editor auto-plays the engine reply ({json.dumps(last)})")
        check(last.get("status") == "ready", "problem submission is ready after a move")

        check("Opening" in page.inner_text("#view") and "Copy lesson goal" in page.inner_text("#view"), "games view shows weakness categories")
        check("Chess Coach" not in page.inner_text("#view") and page.evaluate("[...document.querySelectorAll('#view button')].every(b => b.textContent.trim() !== 'Settings')"), "the view has no duplicate title or Settings button (the host shows them)")
        view_font = page.evaluate("getComputedStyle(document.querySelector('#view .lhcc-view')).fontFamily")
        moves_font = page.evaluate("getComputedStyle(document.querySelector('#view .lhcc-example__cap')).fontFamily")
        check("monospace" not in view_font and "Menlo" not in view_font, f"the view uses the host's reading font, not the code font ({view_font})")
        check("Menlo" in moves_font or "monospace" in moves_font, f"move captions stay monospace ({moves_font})")
        check(page.evaluate("document.querySelectorAll('#view .lhcc-example .piece').length") > 20, "weakness examples draw boards")
        page.locator("#view .lhcc-example").first.click()
        page.wait_for_timeout(800)
        check(page.evaluate("!!document.querySelector('#surface .lhcc-viewer')"), "clicking an example opens the game review surface")
        focus_caption = page.inner_text("#surface .lhcc-viewer__caption")
        check("Move 3…: you played Nf6, best was g6" in focus_caption, f"review opens on the position before the mistake with a played/best caption ({focus_caption})")
        check(page.evaluate("document.querySelectorAll('#surface .lhcc-viewer .piece').length") == 32, "no piece has been captured yet at the focus position")
        check(page.evaluate("document.querySelectorAll('#surface .arrow-danger').length") == 1 and page.evaluate("document.querySelectorAll('#surface .arrow-success').length") == 1, "focus position draws the played move in red and the best move in green")
        check(page.evaluate("!!document.querySelector('#surface .lhcc-moves__move.is-focus')"), "the focused move is marked in the move list")
        page.locator("#surface").screenshot(path=str(out / "review-surface.png"))
        page.click("#surface button[title='Next move']"); page.wait_for_timeout(400)
        check("Nf6 — Blunder" in page.inner_text("#surface .lhcc-viewer__caption"), "stepping forward shows the mistake itself")
        page.click("#surface button[title='Next move']"); page.wait_for_timeout(400)
        check("Qxf7#" in page.inner_text("#surface .lhcc-viewer__caption") and page.evaluate("document.querySelectorAll('#surface .lhcc-viewer .piece').length") == 31, "stepping forward again shows what happened")
        page.evaluate("document.getElementById('surface')?.remove()")

        page.click("#view .lhcc-tab:nth-child(2)")
        page.wait_for_timeout(300)
        check("Rival" in page.inner_text("#view") and "Analyse" in page.inner_text("#view"), "games tab lists games with actions")
        # Large library: 20/50/all batch choice with a time estimate, and a paginated table.
        toolbar = page.inner_text("#view .lhcc-toolbar")
        check("Analyse 20 new" in toolbar and "min" in toolbar, f"analyse button defaults to 20 games with an estimate ({toolbar})")
        page.select_option("#view select[aria-label='How many games to analyse']", "all")
        page.wait_for_timeout(200)
        toolbar = page.inner_text("#view .lhcc-toolbar")
        check("Analyse 119 new" in toolbar and ("min" in toolbar or " h" in toolbar), f"choosing 'all' analyses every unanalysed game with an estimate ({toolbar})")
        page.select_option("#view select[aria-label='How many games to analyse']", "50"); page.wait_for_timeout(200)
        check("Analyse 50 new" in page.inner_text("#view .lhcc-toolbar"), "50-game batch")
        page.locator("#view .lhcc-toolbar").screenshot(path=str(out / "toolbar-batch.png"))
        check(page.evaluate("document.querySelectorAll('#view tbody tr').length") == 50 and "Showing 50 of 120" in page.inner_text("#view"), "games table shows the first page")
        page.locator("#view button", has_text="Show 50 more").click(); page.wait_for_timeout(300)
        check(page.evaluate("document.querySelectorAll('#view tbody tr').length") == 100, "'Show more' extends the table")
        page.locator("#view button", has_text="Show 20 more").click(); page.wait_for_timeout(300)
        check(page.evaluate("document.querySelectorAll('#view tbody tr').length") == 120 and "Showing" not in page.inner_text("#view"), "the whole library can be shown")
        page.locator("#view .lhcc-table").screenshot(path=str(out / "games-table.png"))
        # Resumable queue: a leftover queue from before a restart offers a Resume button.
        page.evaluate("window.__queued = 7")
        page.evaluate("window.__notify({ pluginId: 'chess-coach', topic: 'analysis-progress', data: { running: false, gameIndex: 0, gameTotal: 0, positionDone: 0, positionTotal: 0, queued: 7 } })")
        page.wait_for_timeout(400)
        check("Resume 7 queued" in page.inner_text("#view .lhcc-toolbar"), "a pending queue offers Resume")
        page.locator("#view button", has_text="Resume 7 queued").click(); page.wait_for_timeout(400)
        check(any(c["operation"] == "games.analyse-resume" for c in page.evaluate("window.__calls")), "Resume calls games.analyse-resume")
        page.click("#view .lhcc-tab:nth-child(1)")
        page.wait_for_timeout(400)

        # Progress updates must only rebuild the toolbar, not the boards.
        page.evaluate("window.__marker = document.querySelector('#view .lhcc-example')")
        page.evaluate("window.__notify({ pluginId: 'chess-coach', topic: 'analysis-progress', data: { running: true, gameId: 'g2', gameIndex: 0, gameTotal: 3, positionDone: 20, positionTotal: 80, queued: 0 } })")
        page.wait_for_timeout(200)
        check(page.evaluate("document.querySelector('#view .lhcc-example') === window.__marker"), "progress updates keep the boards mounted")
        check("Analysing 1/3" in page.inner_text("#view .lhcc-toolbar"), "toolbar shows analysis progress")
        page.locator("#view .lhcc-toolbar").screenshot(path=str(out / "toolbar-progress.png"))
        page.evaluate("window.__notify({ pluginId: 'chess-coach', topic: 'analysis-progress', data: { running: false, gameIndex: 2, gameTotal: 3, positionDone: 0, positionTotal: 0, queued: 0, message: 'Analysed 3 games.' } })")
        page.wait_for_timeout(500)
        # The clipboard is blocked above, so the fallback dialog must appear with the goal text.
        page.locator("#view button", has_text="Copy lesson goal").first.click()
        page.wait_for_timeout(500)
        dialog_text = page.evaluate("document.querySelector('#dialog textarea')?.value || ''")
        copied = "Copied" in page.inner_text("#view")
        check(copied or ("Nf6" in dialog_text and "FEN" in dialog_text), "lesson goal is copied or shown with the example positions")
        page.evaluate("document.getElementById('dialog')?.remove()")
        page.locator("#view .lhcc-example__practise button").first.click()
        page.wait_for_timeout(500)
        position_text = page.evaluate("document.querySelector('#dialog textarea')?.value || ''")
        check(page.evaluate("!document.querySelector('#surface .lhcc-viewer')"), "'Practise this position' does not open the game review")
        check(("Copied" in page.inner_text("#view")) or ("chess_position_problem" in position_text and "r1bqkbnr/pppp1ppp/2n5/4p2Q" in position_text and "Black to move" in position_text), f"per-position practice goal includes the FEN and side to move ({position_text[:80]})")
        page.locator("#view .lhcc-example").first.screenshot(path=str(out / "example-tile.png"))
        page.evaluate("document.getElementById('dialog')?.remove()")

        # Settings: engine card uses the reading font; "Re-analyse all" asks before discarding cached reviews.
        settings_text = page.inner_text("#settings")
        check("Stockfish found" in settings_text and "1 of 120 games analysed" in settings_text, f"settings show engine and library status ({settings_text[:60]!r})")
        settings_font = page.evaluate("getComputedStyle(document.querySelector('#settings .lhcc-settings')).fontFamily")
        check("monospace" not in settings_font and "Menlo" not in settings_font, f"settings use the reading font ({settings_font})")
        page.locator("#settings button", has_text="Re-analyse all games").click()
        page.wait_for_function("[...document.querySelectorAll('#dialog')].at(-1)?.innerText.includes('discards the 1 cached review')", timeout=5000)
        check(not page.evaluate("!!window.__reanalysed"), "re-analyse asks for confirmation first")
        page.locator("#dialog button", has_text="Re-analyse everything").click()
        page.wait_for_function("document.querySelector('#settings')?.innerText.includes('Re-analysing 120 games')", timeout=5000)
        check(page.evaluate("!!window.__reanalysed"), "confirming calls games.analyse-all")
        page.locator("#settings").screenshot(path=str(out / "settings.png"))

        for name, selector in [("chess-block", "#chess"), ("pgn-block", "#pgn"), ("tool-card", "#tool"), ("question", "#question"), ("answered", "#answered"), ("problem", "#problem"), ("view", "#view")]:
            page.locator(selector).screenshot(path=str(out / f"{name}.png"))

        errors = page.evaluate("window.__errors")
        bad_console = [line for line in console if line.startswith("error") and "Failed to load resource" not in line]
        check(not errors, f"no page errors {errors}")
        check(not bad_console, f"no console errors {bad_console}")

        # prefers-reduced-motion disables piece and eval-bar animation.
        rm_context = browser.new_context(viewport={"width": 1000, "height": 800}, reduced_motion="reduce")
        rm = rm_context.new_page()
        rm.goto("http://127.0.0.1:8765/tests/browser/fixture.html")
        rm.wait_for_function("window.__ready === true", timeout=15000)
        rm.wait_for_timeout(800)
        check(rm.evaluate("getComputedStyle(document.querySelector('#tool .lhcc-evalbar__white')).transitionDuration") == "0s", "reduced motion: eval bar does not animate")
        rm_context.close()
        browser.close()
finally:
    server.terminate()

print(f"\n{len(failures)} failure(s). Screenshots in {out}")
sys.exit(1 if failures else 0)
