// Falls die App nicht startet (z. B. Datenbank blockiert oder Skriptfehler): nach 6 s einen Hinweis zeigen.
// Eigene Datei statt Inline-Skript, damit strenge Sicherheitsregeln (CSP) gelten können.
(function () {
  var fehler = '';
  window.addEventListener('error', function (e) { fehler = e.message || ''; });
  setTimeout(function () {
    var v = document.getElementById('view');
    if (!v || v.innerHTML.trim() || document.getElementById('rundgang')) return;
    v.innerHTML = '<div class="karte start-problem"><h2 style="margin-top:0">Die App startet nicht</h2>' +
      '<p>Meist ist Bexeta noch in einem <strong>anderen Tab oder Fenster</strong> geöffnet. Bitte dort schließen und hier neu laden. Deine Daten bleiben erhalten.</p>' +
      (fehler ? '<p class="hinweis">Technischer Hinweis: ' + fehler.replace(/</g, '&lt;') + '</p>' : '') +
      '<div class="aktionen"><button class="primaer" id="neu-laden">Seite neu laden</button></div></div>';
    document.getElementById('neu-laden').addEventListener('click', function () { location.reload(); });
  }, 6000);
})();
