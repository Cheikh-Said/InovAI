/* ============================================================
   InovAI Club — reusable card interaction (card.html)
   Works for any number of .showcase elements on the page.
   JS only toggles the state / tilt values; CSS does the animating.
   ============================================================ */

(function () {
  "use strict";

  const CARD_SELECTOR = ".showcase";
  const ACTIVE_CLASS = "is-active";

  function setUpCard(card) {
    if (card.dataset.cardReady === "true") return;
    card.dataset.cardReady = "true";

    // Keyboard focus for every card, even if the markup forgets tabindex
    if (!card.hasAttribute("tabindex")) card.tabIndex = 0;

    // Optional per-card tilt, e.g. data-tilt-normal="-3deg" data-tilt-hover="4deg"
    ["normal", "hover"].forEach((key) => {
      const value = card.dataset["tilt" + key.charAt(0).toUpperCase() + key.slice(1)];
      if (value) card.style.setProperty("--tilt-" + key, value);
    });

    const open = () => card.classList.add(ACTIVE_CLASS);
    const close = () => card.classList.remove(ACTIVE_CLASS);

    card.addEventListener("pointerenter", open);
    card.addEventListener("pointerleave", close);
    card.addEventListener("focusin", open);
    card.addEventListener("focusout", (event) => {
      if (!card.contains(event.relatedTarget)) close();
    });

    // Touch devices have no hover: tap to toggle the reveal
    card.addEventListener("click", () => {
      if (window.matchMedia("(hover: none)").matches) {
        card.classList.toggle(ACTIVE_CLASS);
      }
    });
  }

  function initCards(root) {
    const scope = root || document;
    scope.querySelectorAll(CARD_SELECTOR).forEach(setUpCard);
    return scope;
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => initCards(document));
  } else {
    initCards(document);
  }

  // Expose it so dynamically added cards can be initialised later:
  // initCards(newCardsContainer)
  window.initCards = initCards;
})();
