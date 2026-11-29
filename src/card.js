/* ============================================================
   InovAI Club — reusable card interaction (index html)
   - Creates n cards from the first card in #cardGrid
   - Hover / focus reveals a card
   - Clicking a card focuses it in the centre of the page and
     blurs everything else; click outside or press Escape to exit
   ============================================================ */

(function () {
  "use strict";

  const CARD_SELECTOR = ".showcase";
  const ACTIVE_CLASS = "is-active";
  const FOCUSED_CLASS = "is-focused";

  let focusedCard = null;

  // Panel layout: "U" | "D" | "L" | "R" | "LR" | "UD"
  // LR = name on the left, role on the right
  // L / R = both on the right side
  // U = both above, D = both below, UD = name above / role below
  const LAYOUT = "LR";

  // Pointing-pose photos, shown only when a card is revealed
  const PHOTOS = [
    "asset/SoufianeLR_hover.png",
    "asset/SoufianeR_hover.png"
  ];

  // The rightmost card gets the right-pointing pose; the others use LR
  function setLayoutClass(card, value) {
    Array.from(card.classList).forEach((name) => {
      if (name.startsWith("layout-")) card.classList.remove(name);
    });
    card.classList.add("layout-" + value);
  }

  function applyLayoutClass(card, value) {
    card.dataset.layout = value;
    setLayoutClass(card, value);
  }

  function applyPhoto(card, index, count) {
    const img = card.querySelector(".portrait-photo--hover");
    if (!img) return;
    const choice = card.dataset.photo; // "LR" or "R" overrides the default
    let layout;
    if (choice === "R") {
      img.src = PHOTOS[1];
      layout = "R";
    } else if (choice === "LR") {
      img.src = PHOTOS[0];
      layout = "LR";
    } else {
      const rightSide = index === count - 1;
      img.src = PHOTOS[rightSide ? 1 : 0];
      layout = rightSide ? "R" : "LR";
    }
    // An explicit data-layout / data-position on the card always wins
    if (!card.dataset.layout && !card.dataset.position) {
      setLayoutClass(card, layout);
    }

    // Each pose has its own finger positions — don't force one shared gap.
    if (layout === "R") {
      card.classList.add("card-custom");
      card.style.setProperty("--name-y", "-130px");
      card.style.setProperty("--role-y", "-34px");
    } else if (layout === "LR") {
      card.classList.add("card-custom");
      card.style.setProperty("--name-y", "-60px");
      card.style.setProperty("--role-y", "-60px");
    }
  }

  function clearFocus() {
    if (!focusedCard) return;
    focusedCard.classList.remove(FOCUSED_CLASS, ACTIVE_CLASS);
    focusedCard = null;
    document.body.classList.remove("has-focused-card");
  }

  function focusCard(card) {
    if (focusedCard && focusedCard !== card) {
      focusedCard.classList.remove(FOCUSED_CLASS, ACTIVE_CLASS);
    }
    focusedCard = card;
    // Clicking only selects / centres the card.
    // The reveal is decided separately by hover, keyboard focus, or a second tap.
    card.classList.add(FOCUSED_CLASS);
    document.body.classList.add("has-focused-card");
  }

  function setUpCard(card) {
    if (card.dataset.cardReady === "true") return;
    card.dataset.cardReady = "true";

    if (!card.hasAttribute("tabindex")) card.tabIndex = 0;

    // Respect a layout already chosen by createCard / applyPhoto
    if (!Array.from(card.classList).some((name) => name.startsWith("layout-"))) {
      setLayoutClass(card, card.dataset.layout || card.dataset.position || LAYOUT);
    }

    // Optional per-card tilt: data-tilt-normal / data-tilt-hover
    ["normal", "hover"].forEach((key) => {
      const value = card.dataset["tilt" + key.charAt(0).toUpperCase() + key.slice(1)];
      if (value) card.style.setProperty("--tilt-" + key, value);
    });

    card.addEventListener("click", () => {
      // First click selects the card; clicking it again toggles the reveal
      // (useful on touch screens where there is no hover).
      if (focusedCard === card) {
        card.classList.toggle(ACTIVE_CLASS);
      } else {
        focusCard(card);
      }
    });
  }

  function initCards(root) {
    const scope = root || document;
    scope.querySelectorAll(CARD_SELECTOR).forEach(setUpCard);
    return scope;
  }

  // Clone the first card until there are n cards on the page
  function createCards(n) {
    const grid = document.getElementById("cardGrid");
    if (!grid) return;

    const template = grid.querySelector(CARD_SELECTOR);
    if (!template) return;

    const count = Math.max(1, Number(n) || 1);
    const cards = grid.querySelectorAll(CARD_SELECTOR);
    cards.forEach((card, index) => {
      if (index > 0) card.remove();
    });

    for (let i = 1; i < count; i += 1) {
      const clone = template.cloneNode(true);
      delete clone.dataset.cardReady;
      grid.appendChild(clone);
    }

    const allCards = grid.querySelectorAll(CARD_SELECTOR);
    allCards.forEach((card, index) => applyPhoto(card, index, allCards.length));
    initCards(grid);
  }

  document.addEventListener("click", (event) => {
    if (focusedCard && !focusedCard.contains(event.target)) clearFocus();
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") clearFocus();
  });

  function start() {
    initCards(document);
    createCards(3); // default number of cards
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }

  /* ---------- Reusable card factory ---------- */

  const SIDES = ["R", "L", "LR", "U", "D", "UD"];
  const VERTICAL_SIDES = ["R", "L", "LR"];

  function validateSide(value) {
    const side = String(value === undefined || value === null ? "R" : value).toUpperCase();
    if (!SIDES.includes(side)) {
      throw new TypeError('createCard: positionSide must be one of ' + SIDES.join(", "));
    }
    return side;
  }

  function validateOffset(value, fallback, label) {
    if (value === undefined || value === null) return fallback;
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw new TypeError("createCard: " + label + " must be a finite number");
    }
    return value;
  }

  // Keep the requested order, but push the second card clear of the first.
  function resolveCollision(first, second, minGap) {
    if (Math.abs(second - first) >= minGap) return second;
    return second >= first ? first + minGap : first - minGap;
  }

  /**
   * Create a card with its name and role info cards.
   *
   * createCard({
   *   positionSide: "R",        // R | L | LR | U | D | UD
   *   position_name_card: 80,   // px (Y axis for R/L/LR, X axis for U/D/UD)
   *   position_role_card: 160   // px
   * });
   */
  function createCard(config) {
    const cfg = config || {};
    const side = validateSide(cfg.positionSide);
    const vertical = VERTICAL_SIDES.includes(side);

    const nameOffset = validateOffset(
      cfg.position_name_card, vertical ? 0 : -90, "position_name_card"
    );
    const roleOffset = validateOffset(
      cfg.position_role_card, vertical ? 92 : 90, "position_role_card"
    );

    const grid = document.getElementById("cardGrid") || document.body;
    const template = grid.querySelector(CARD_SELECTOR) || document.querySelector(CARD_SELECTOR);
    if (!template) throw new Error("createCard: no card template found in the page");

    const card = template.cloneNode(true);
    delete card.dataset.cardReady;
    card.classList.remove(FOCUSED_CLASS, ACTIVE_CLASS);
    card.classList.add("card-custom");
    setLayoutClass(card, side);

    grid.appendChild(card);

    const namePanel = card.querySelector(".panel--name");
    const rolePanel = card.querySelector(".panel--role");
    if (!namePanel || !rolePanel) return card;

    // Same-side modes need collision handling along the active axis.
    const singleSide = ["R", "L", "U", "D"].includes(side);
    const gap = vertical
      ? namePanel.offsetHeight + 18
      : namePanel.offsetWidth + 16;
    const finalRole = singleSide
      ? resolveCollision(nameOffset, roleOffset, gap)
      : roleOffset;

    if (vertical) {
      card.style.setProperty("--name-y", nameOffset + "px");
      card.style.setProperty("--role-y", finalRole + "px");
    } else {
      card.style.setProperty("--name-x", nameOffset + "px");
      card.style.setProperty("--role-x", finalRole + "px");
    }

    setUpCard(card);
    return card;
  }

  function getCards() {
    return document.querySelectorAll(CARD_SELECTOR);
  }

  // Preset layouts: U | D | L | R | LR | UD — all cards, or one card by index
  function setCardLayout(value, index) {
    const cards = getCards();
    if (index === undefined) cards.forEach((card) => applyLayoutClass(card, value));
    else if (cards[index]) applyLayoutClass(cards[index], value);
  }

  // Direct control: set any CSS position on a panel, e.g.
  // setPanelPosition(0, "name", { left: "calc(50% + 20px)", top: "10px" })
  function setPanelPosition(index, panel, css) {
    const card = getCards()[index];
    const el = card && card.querySelector(".panel--" + panel);
    if (!el) return;
    Object.keys(css || {}).forEach((key) => {
      el.style[key] = css[key];
    });
  }

  // Control the slide-in direction:
  // setPanelTransform(0, "role", "translate(200px, 0)", "translate(0, 0)")
  function setPanelTransform(index, panel, hidden, shown) {
    const card = getCards()[index];
    const el = card && card.querySelector(".panel--" + panel);
    if (!el) return;
    if (hidden) el.style.setProperty("--hidden", hidden);
    if (shown) el.style.setProperty("--shown", shown);
  }

  // Convenience: put a panel on the left or right side of its card
  function setPanelSide(index, panel, side) {
    const right = String(side).toLowerCase() === "r" || String(side).toLowerCase() === "right";
    setPanelPosition(index, panel, {
      left: right ? "calc(50% + 172px)" : "auto",
      right: right ? "auto" : "calc(50% + 172px)",
      top: "50%",
      bottom: "auto"
    });
    setPanelTransform(
      index, panel,
      right ? "translate(-196px, -50%)" : "translate(196px, -50%)",
      "translate(0, -50%)"
    );
  }

  window.createCard = createCard;
  window.initCards = initCards;
  window.createCards = createCards;
  window.setCardLayout = setCardLayout;
  window.setPanelPosition = setPanelPosition;
  window.setPanelTransform = setPanelTransform;
  window.setPanelSide = setPanelSide;
})();
