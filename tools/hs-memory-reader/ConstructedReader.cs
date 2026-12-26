using System;
using System.Collections.Generic;
using System.Text;

namespace HsMemoryReader
{
    /// <summary>
    /// Phase 2 (Constructed/Ranked selected deck, sideboard/Zilliax modules, match players)
    /// and Phase 3 (Full card collection + Arcane Dust) read-only Mono memory readers.
    /// </summary>
    internal static class ConstructedReader
    {
        public static void RunConstructed(MonoInspector mono)
        {
            MonoClassInfo collCls = mono.FindClass("CollectionManager");
            if (collCls == null)
            {
                WriteError("collection_manager_class_not_found");
                return;
            }
            long collInst = mono.ReadStaticPtr(collCls, "s_instance");
            if (collInst <= 0x10000)
            {
                WriteError("collection_manager_not_active");
                return;
            }

            long selectedDeckId = ReadSelectedDeckId(mono);
            var decks = ReadAllCollectionDecks(mono, collInst, collCls);
            DeckSnapshot selected = null;
            if (selectedDeckId != 0)
            {
                foreach (var d in decks)
                {
                    if (d.Id == selectedDeckId) { selected = d; break; }
                }
            }
            if (selected == null && decks.Count > 0) selected = decks[0];

            var players = ReadMatchPlayers(mono);

            var sb = new StringBuilder();
            sb.Append("{\"ok\":true,\"mode\":\"constructed\"");
            sb.Append(",\"selectedDeckId\":").Append(selectedDeckId);
            sb.Append(",\"deckCount\":").Append(decks.Count);
            sb.Append(",\"selectedDeck\":");
            if (selected != null) AppendDeckJson(sb, selected);
            else sb.Append("null");
            sb.Append(",\"decks\":[");
            int cap = Math.Min(decks.Count, 27);
            for (int i = 0; i < cap; i++)
            {
                if (i > 0) sb.Append(',');
                AppendDeckJson(sb, decks[i]);
            }
            sb.Append("],\"players\":[");
            for (int i = 0; i < players.Count; i++)
            {
                if (i > 0) sb.Append(',');
                sb.Append('"').Append(Escape(players[i])).Append('"');
            }
            sb.Append("]}");
            Console.WriteLine(sb.ToString());
        }

        public static void RunCollection(MonoInspector mono)
        {
            MonoClassInfo collCls = mono.FindClass("CollectionManager");
            if (collCls == null)
            {
                WriteError("collection_manager_class_not_found");
                return;
            }
            long collInst = mono.ReadStaticPtr(collCls, "s_instance");
            if (collInst <= 0x10000)
            {
                WriteError("collection_manager_not_active");
                return;
            }

            var owned = new Dictionary<string, int>(StringComparer.Ordinal);
            var ownedByDbf = new Dictionary<int, int>();
            int totalOwned = 0;
            long listPtr = mono.ReadInstancePtr(collInst, collCls, "m_collectibleCards");
            MonoClassInfo cardCls = mono.FindClass("CollectibleCard");
            MonoClassInfo entityDefCls = mono.FindClass("EntityDef");
            if (listPtr > 0x10000 && cardCls != null)
            {
                foreach (long cardObj in mono.ReadMonoObjectList(listPtr, 32000))
                {
                    int cnt = mono.ReadInstanceInt(cardObj, cardCls, "<OwnedCount>k__BackingField");
                    if (cnt <= 0) cnt = mono.ReadInstanceInt(cardObj, cardCls, "m_OwnedCount");
                    if (cnt <= 0) cnt = mono.ReadInstanceInt(cardObj, cardCls, "OwnedCount");
                    if (cnt <= 0 || cnt > 99) continue;

                    int dbfId = mono.ReadInstanceInt(cardObj, cardCls, "m_CardDbId");
                    if (dbfId > 0)
                    {
                        int prevDbf;
                        ownedByDbf.TryGetValue(dbfId, out prevDbf);
                        ownedByDbf[dbfId] = prevDbf + cnt;
                        totalOwned += cnt;
                    }
                    else
                    {
                        string cid = ReadCollectibleCardId(mono, cardObj, cardCls, entityDefCls);
                        if (!string.IsNullOrEmpty(cid))
                        {
                            int prev;
                            owned.TryGetValue(cid, out prev);
                            owned[cid] = prev + cnt;
                            totalOwned += cnt;
                        }
                    }
                }
            }

            long dust = ReadArcaneDust(mono);

            var sb = new StringBuilder();
            sb.Append("{\"ok\":true,\"mode\":\"collection\"");
            sb.Append(",\"dust\":").Append(dust);
            sb.Append(",\"uniqueCards\":").Append(ownedByDbf.Count + owned.Count);
            sb.Append(",\"totalOwned\":").Append(totalOwned);
            sb.Append(",\"cardsByDbf\":{");
            bool firstDbf = true;
            foreach (var kv in ownedByDbf)
            {
                if (!firstDbf) sb.Append(',');
                firstDbf = false;
                sb.Append('"').Append(kv.Key).Append("\":").Append(kv.Value);
            }
            sb.Append("},\"cards\":{");
            bool first = true;
            foreach (var kv in owned)
            {
                if (!first) sb.Append(',');
                first = false;
                sb.Append('"').Append(Escape(kv.Key)).Append("\":").Append(kv.Value);
            }
            sb.Append("}}");
            Console.WriteLine(sb.ToString());
        }

        private static string ReadCollectibleCardId(MonoInspector mono, long cardObj, MonoClassInfo cardCls, MonoClassInfo entityDefCls)
        {
            long cidPtr = mono.ReadInstancePtr(cardObj, cardCls, "m_CardId");
            if (cidPtr <= 0x10000) cidPtr = mono.ReadInstancePtr(cardObj, cardCls, "CardId");
            string cid = mono.ReadMonoString(cidPtr);
            if (!string.IsNullOrEmpty(cid)) return cid;

            if (entityDefCls != null)
            {
                long entDef = mono.ReadInstancePtr(cardObj, cardCls, "m_EntityDef");
                if (entDef > 0x10000)
                {
                    long p = mono.ReadInstancePtr(entDef, entityDefCls, "m_cardId");
                    if (p <= 0x10000) p = mono.ReadInstancePtr(entDef, entityDefCls, "m_CardId");
                    cid = mono.ReadMonoString(p);
                    if (!string.IsNullOrEmpty(cid)) return cid;
                }
            }
            return null;
        }

        private static long ReadSelectedDeckId(MonoInspector mono)
        {
            MonoClassInfo pickerCls = mono.FindClass("DeckPickerTrayDisplay");
            if (pickerCls == null) return 0;
            long pickerInst = mono.ReadStaticPtr(pickerCls, "s_instance");
            if (pickerInst <= 0x10000) return 0;

            long boxPtr = mono.ReadInstancePtr(pickerInst, pickerCls, "m_selectedCustomDeckBox");
            if (boxPtr > 0x10000)
            {
                MonoClassInfo boxCls = mono.FindClass("CollectionDeckBoxVisual");
                if (boxCls != null)
                {
                    long id = mono.ReadInstanceInt64(boxPtr, boxCls, "m_deckID");
                    if (id != 0) return id;
                }
            }
            return mono.ReadInstanceInt64(pickerInst, pickerCls, "m_selectedDeckID");
        }

        private sealed class DeckSnapshot
        {
            public long Id;
            public string Name;
            public string HeroCardId;
            public List<string> CardIds = new List<string>();
            public List<string> SideboardCardIds = new List<string>();
        }

        private static List<DeckSnapshot> ReadAllCollectionDecks(MonoInspector mono, long collInst, MonoClassInfo collCls)
        {
            var result = new List<DeckSnapshot>();
            long decksMap = mono.ReadInstancePtr(collInst, collCls, "m_decks");
            if (decksMap <= 0x10000) return result;

            MonoClassInfo deckCls = mono.FindClass("CollectionDeck");
            MonoClassInfo slotCls = mono.FindClass("CollectionDeckSlot");
            if (deckCls == null || slotCls == null) return result;

            foreach (long deckPtr in ReadMapObjectValues(mono, decksMap, deckCls.Address, 64))
            {
                string heroId;
                var cards = Program.ReadCollectionDeckCards(mono, deckPtr, deckCls, slotCls, out heroId);
                if (cards.Count == 0) continue;

                long namePtr = mono.ReadInstancePtr(deckPtr, deckCls, "m_name");
                if (namePtr <= 0x10000) namePtr = mono.ReadInstancePtr(deckPtr, deckCls, "Name");
                string name = mono.ReadMonoString(namePtr) ?? "";
                long id = mono.ReadInstanceInt64(deckPtr, deckCls, "ID");
                if (id == 0) id = mono.ReadInstanceInt64(deckPtr, deckCls, "m_id");

                var snap = new DeckSnapshot
                {
                    Id = id,
                    Name = name,
                    HeroCardId = heroId,
                    CardIds = cards,
                    SideboardCardIds = ReadDeckSideboards(mono, deckPtr, deckCls, slotCls)
                };
                result.Add(snap);
            }
            return result;
        }

        private static List<string> ReadDeckSideboards(MonoInspector mono, long deckPtr, MonoClassInfo deckCls, MonoClassInfo slotCls)
        {
            var sideIds = new List<string>();
            long sbManager = mono.ReadInstancePtr(deckPtr, deckCls, "m_sideboardManager");
            if (sbManager <= 0x10000) return sideIds;
            MonoClassInfo mgrCls = mono.FindClass("SideboardManager");
            MonoClassInfo sbDeckCls = mono.FindClass("SideboardDeck");
            if (mgrCls == null || sbDeckCls == null) return sideIds;

            long sbMap = mono.ReadInstancePtr(sbManager, mgrCls, "m_sideboards");
            if (sbMap <= 0x10000) return sideIds;
            foreach (long sbDeck in ReadMapObjectValues(mono, sbMap, sbDeckCls.Address, 16))
            {
                long slots = mono.ReadInstancePtr(sbDeck, sbDeckCls, "m_slots");
                if (slots <= 0x10000) continue;
                foreach (long slot in mono.ReadMonoObjectList(slots, 32))
                {
                    long cidPtr = mono.ReadInstancePtr(slot, slotCls, "m_cardId");
                    if (cidPtr <= 0x10000) cidPtr = mono.ReadInstancePtr(slot, slotCls, "CardID");
                    if (cidPtr <= 0x10000) cidPtr = mono.ReadInstancePtr(slot, slotCls, "m_cardID");
                    string cid = mono.ReadMonoString(cidPtr);
                    if (string.IsNullOrEmpty(cid)) continue;
                    int count = Program.ReadSlotCount(mono, slot, slotCls);
                    for (int c = 0; c < Math.Min(count, 10); c++) sideIds.Add(cid);
                }
            }
            return sideIds;
        }

        private static List<string> ReadMatchPlayers(MonoInspector mono)
        {
            var names = new List<string>();
            MonoClassInfo gsCls = mono.FindClass("GameState");
            MonoClassInfo plCls = mono.FindClass("Player");
            if (gsCls == null || plCls == null) return names;
            long gsInst = mono.ReadStaticPtr(gsCls, "s_instance");
            if (gsInst <= 0x10000) return names;

            long pMap = mono.ReadInstancePtr(gsInst, gsCls, "m_playerMap");
            if (pMap <= 0x10000) return names;
            foreach (long pl in ReadMapObjectValues(mono, pMap, plCls.Address, 8))
            {
                long namePtr = mono.ReadInstancePtr(pl, plCls, "m_name");
                string n = mono.ReadMonoString(namePtr);
                if (!string.IsNullOrEmpty(n)) names.Add(n);
            }
            return names;
        }

        private static long ReadArcaneDust(MonoInspector mono)
        {
            MonoClassInfo dustCls = mono.FindClass("NetCacheArcaneDustBalance");
            if (dustCls == null) return -1;
            MonoClassInfo ncCls = mono.FindClass("NetCache");
            if (ncCls == null) return -1;
            long ncInst = mono.ReadStaticPtr(ncCls, "s_instance");
            if (ncInst <= 0x10000) return -1;
            long mapPtr = mono.ReadInstancePtr(ncInst, ncCls, "m_netCache");
            if (mapPtr <= 0x10000) return -1;
            foreach (long obj in ReadMapObjectValues(mono, mapPtr, dustCls.Address, 64))
            {
                return mono.ReadInstanceInt64(obj, dustCls, "<Balance>k__BackingField");
            }
            return -1;
        }

        private static List<long> ReadMapObjectValues(MonoInspector mono, long mapAddr, long expectedClsAddr, int maxItems)
        {
            var result = new List<long>();
            if (mapAddr <= 0x100000 || expectedClsAddr <= 0x100000) return result;
            ProcessMem mem = mono.Mem;
            var seen = new HashSet<long>();

            for (int off = 0x10; off <= 0x38; off += 8)
            {
                long arr = mem.ReadPtr(mapAddr + off);
                if (arr <= 0x100000 || arr > 0x7FFFFFFFFFFF) continue;
                int len = mem.ReadInt32(arr + 0x18);
                if (len <= 0 || len > 4096) continue;

                int scan = Math.Min(len, Math.Max(maxItems * 2, 64));
                for (int i = 0; i < scan && result.Count < maxItems; i++)
                {
                    long elem = mem.ReadPtr(arr + 0x20 + i * 8L);
                    if (elem > 0x100000 && seen.Add(elem) && mono.GetObjectClassAddress(elem) == expectedClsAddr)
                        result.Add(elem);
                }
                if (result.Count > 0) return result;

                for (int i = 0; i < scan && result.Count < maxItems; i++)
                {
                    long elem = mem.ReadPtr(arr + 0x20 + i * 24L + 16L);
                    if (elem > 0x100000 && seen.Add(elem) && mono.GetObjectClassAddress(elem) == expectedClsAddr)
                        result.Add(elem);
                }
                if (result.Count > 0) return result;
            }
            return result;
        }

        private static void AppendDeckJson(StringBuilder sb, DeckSnapshot d)
        {
            sb.Append("{\"id\":").Append(d.Id);
            sb.Append(",\"name\":\"").Append(Escape(d.Name)).Append("\"");
            sb.Append(",\"heroCardId\":\"").Append(Escape(d.HeroCardId)).Append("\"");
            sb.Append(",\"cardIds\":[");
            for (int i = 0; i < d.CardIds.Count; i++)
            {
                if (i > 0) sb.Append(',');
                sb.Append('"').Append(Escape(d.CardIds[i])).Append('"');
            }
            sb.Append("],\"sideboardCardIds\":[");
            for (int i = 0; i < d.SideboardCardIds.Count; i++)
            {
                if (i > 0) sb.Append(',');
                sb.Append('"').Append(Escape(d.SideboardCardIds[i])).Append('"');
            }
            sb.Append("]}");
        }

        private static string Escape(string s)
        {
            if (string.IsNullOrEmpty(s)) return "";
            return s.Replace("\\", "\\\\").Replace("\"", "\\\"").Replace("\r", "").Replace("\n", "");
        }

        public static void RunInspect(MonoInspector mono)
        {
            ProcessMem mem = mono.Mem;
            MonoClassInfo collCls = mono.FindClass("CollectionManager");
            long collInst = collCls != null ? mono.ReadStaticPtr(collCls, "s_instance") : 0;
            long listPtr = collInst > 0x10000 ? mono.ReadInstancePtr(collInst, collCls, "m_collectibleCards") : 0;
            int listSize = listPtr > 0x10000 ? mem.ReadInt32(listPtr + 0x18) : -1;
            long listItems = listPtr > 0x10000 ? mem.ReadPtr(listPtr + 0x10) : 0;
            int arrLen = listItems > 0x10000 ? mem.ReadInt32(listItems + 0x18) : -1;
            long firstCard = (listItems > 0x10000 && arrLen > 0) ? mem.ReadPtr(listItems + 0x20) : 0;
            MonoClassInfo cardCls = mono.FindClass("CollectibleCard");
            int firstOwned = (firstCard > 0x10000 && cardCls != null) ? mono.ReadInstanceInt(firstCard, cardCls, "<OwnedCount>k__BackingField") : -1;
            int firstDbf = (firstCard > 0x10000 && cardCls != null) ? mono.ReadInstanceInt(firstCard, cardCls, "m_CardDbId") : -1;

            long decksMap = collInst > 0x10000 ? mono.ReadInstancePtr(collInst, collCls, "m_decks") : 0;
            MonoClassInfo deckCls = mono.FindClass("CollectionDeck");
            MonoClassInfo slotCls = mono.FindClass("CollectionDeckSlot");
            string slotCountHex = "";
            if (decksMap > 0x10000 && deckCls != null && slotCls != null)
            {
                var decks = ReadMapObjectValues(mono, decksMap, deckCls.Address, 16);
                foreach (long dk in decks)
                {
                    long slots = mono.ReadInstancePtr(dk, deckCls, "m_slots");
                    var slotList = mono.ReadMonoObjectList(slots, 5);
                    if (slotList.Count == 0) continue;
                    long mc = mono.ReadInstancePtr(slotList[0], slotCls, "m_count");
                    MonoClassInfo mcCls = (mc > 0x100000 && mc < 0x7FFFFFFFFFFF) ? mono.InspectObjectClass(mc) : null;
                    int resolved = Program.ReadSlotCount(mono, slotList[0], slotCls);
                    var hex = new StringBuilder();
                    hex.Append("cls=").Append(mcCls != null ? mcCls.Name : "int")
                       .Append(" fields=").Append(mcCls != null ? mcCls.FieldOffsets.Count : 0)
                       .Append(" resolved=").Append(resolved)
                       .Append(" ptr=").Append(mc.ToString("X"));
                    if (mcCls != null)
                    {
                        for (int o = 0x10; o <= 0x38; o += 8)
                            hex.Append(" +").Append(o.ToString("X")).Append("=").Append(mem.ReadPtr(mc + o).ToString("X"));
                    }
                    slotCountHex = hex.ToString();
                    break;
                }
            }

            Console.WriteLine(string.Format(
                "{{\"ok\":true,\"mode\":\"inspect\",\"listPtr\":\"{0:X}\",\"listSize\":{1},\"arrLen\":{2},\"firstOwned\":{3},\"firstDbf\":{4},\"slotCount\":\"{5}\"}}",
                listPtr, listSize, arrLen, firstOwned, firstDbf, Escape(slotCountHex)));
        }

        private static void WriteError(string reason)
        {
            Console.WriteLine("{\"ok\":false,\"reason\":\"" + Escape(reason) + "\"}");
        }
    }
}
