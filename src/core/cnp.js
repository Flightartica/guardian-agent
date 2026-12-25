// Lelang Contract Net Vickrey, diporting dari auction() di simulasi/sim.js.
// participants: [{ id, full, load, skill }], load = sisa pekerjaan responder.
function runAuction(participants, work) {
  const refused = participants.filter(p => p.full).map(p => p.id);
  const bids = participants.filter(p => !p.full)
    .map(p => ({ id: p.id, bid: p.load + work / p.skill }))
    .sort((a, b) => a.bid - b.bid);
  if (!bids.length) return { refused, bids, winner: null, payment: null };
  // Pemenang dibayar tawaran kedua; jika hanya ada satu penawar, tawarannya sendiri.
  return { refused, bids, winner: bids[0].id, payment: (bids[1] || bids[0]).bid };
}

module.exports = { runAuction };
