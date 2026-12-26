using System;
using System.Collections.Generic;
using System.Text;

namespace HsMemoryReader
{
    internal static class Program
    {
        private static int Main(string[] args)
        {
            Console.OutputEncoding = Encoding.UTF8;
            string mode = "probe";
            foreach (string arg in args)
            {
                if (arg.StartsWith("--mode=", StringComparison.OrdinalIgnoreCase))
                    mode = arg.Substring(7).Trim().ToLowerInvariant();
            }

            string err;
            using (ProcessMem mem = ProcessMem.AttachHearthstone(out err))
            {
                if (mem == null)
                {
                    WriteJsonError(err ?? "attach_failed");
                    return 0;
                }

                var mono = new MonoInspector(mem);
                if (!mono.Initialize(out err))
                {
                    WriteJsonError(err ?? "mono_init_failed");
                    return 0;
                }

                if (mode == "probe")
                {
                    RunProbe(mono);
                    return 0;
                }
                if (mode == "dump")
                {
                    string clsName = "DraftManager";
                    foreach (string arg in args)
                    {
                        if (arg.StartsWith("--class=", StringComparison.OrdinalIgnoreCase))
                            clsName = arg.Substring(8).Trim();
                    }
                    RunDump(mono, clsName);
                    return 0;
                }
                if (mode == "arena")
                {
                    RunArena(mono);
                    return 0;
                }
                if (mode == "constructed")
                {
                    ConstructedReader.RunConstructed(mono);
                    return 0;
                }
                if (mode == "collection")
                {
                    ConstructedReader.RunCollection(mono);
                    return 0;
                }
                if (mode == "inspect")
                {
                    ConstructedReader.RunInspect(mono);
                    return 0;
                }
                WriteJsonError("unsupported_mode:" + mode);
                return 0;
            }
        }

        private static void RunProbe(MonoInspector mono)
        {
            // Look up CollectionManager first so _vtableDataOff is calibrated via s_instance!
            MonoClassInfo coll = mono.FindClass("CollectionManager");
            MonoClassInfo draft = mono.FindClass("DraftManager");
            MonoClassInfo deckPicker = mono.FindClass("DeckPickerTrayDisplay");
            MonoClassInfo netCache = mono.FindClass("NetCache");
            MonoClassInfo svc = mono.FindClass("ServiceManager");
            var sb = new StringBuilder();
            sb.Append("{\"ok\":true,\"mode\":\"probe\"");
            sb.Append(",\"monoBase\":\"").Append(mono.MonoBase.ToString("X")).Append("\"");
            sb.Append(",\"rootDomain\":\"").Append(mono.RootDomain.ToString("X")).Append("\"");
            sb.Append(",\"assemblyImage\":\"").Append(mono.AssemblyCSharpImage.ToString("X")).Append("\"");
            sb.Append(",\"offsets\":\"").Append(Escape(mono.DiscoveredOffsets)).Append(",vd=0x").Append(mono.VtableDataOff.ToString("X")).Append("\"");
            sb.Append(",\"classes\":{");
            sb.Append("\"DraftManager\":").Append(draft != null ? draft.FieldOffsets.Count : -1);
            sb.Append(",\"CollectionManager\":").Append(coll != null ? coll.FieldOffsets.Count : -1);
            sb.Append(",\"DeckPickerTrayDisplay\":").Append(deckPicker != null ? deckPicker.FieldOffsets.Count : -1);
            sb.Append(",\"NetCache\":").Append(netCache != null ? netCache.FieldOffsets.Count : -1);
            sb.Append(",\"ServiceManager\":").Append(svc != null ? svc.FieldOffsets.Count : -1);
            sb.Append("},\"staticPtrs\":{");
            sb.Append("\"DraftManager\":\"").Append(draft != null ? draft.StaticDataPtr.ToString("X") : "0").Append("\"");
            sb.Append(",\"CollectionManager\":\"").Append(coll != null ? coll.StaticDataPtr.ToString("X") : "0").Append("\"");
            sb.Append(",\"ServiceManager\":\"").Append(svc != null ? svc.StaticDataPtr.ToString("X") : "0").Append("\"");
            sb.Append("}}");
            Console.WriteLine(sb.ToString());
        }

        private static void RunDump(MonoInspector mono, string clsName)
        {
            mono.FindClass("CollectionManager");
            MonoClassInfo cls = mono.FindClassAnyAssembly(clsName);
            if (cls == null)
            {
                WriteJsonError("class_not_found:" + clsName);
                return;
            }
            var sb = new StringBuilder();
            sb.Append("{\"ok\":true,\"mode\":\"dump\",\"class\":\"").Append(Escape(clsName)).Append("\"");
            sb.Append(",\"staticData\":\"").Append(cls.StaticDataPtr.ToString("X")).Append("\"");
            sb.Append(",\"vdOff\":\"0x").Append(mono.VtableDataOff.ToString("X")).Append("\"");
            sb.Append(",\"fields\":[");
            bool first = true;
            foreach (var kv in cls.FieldOffsets)
            {
                if (!first) sb.Append(',');
                first = false;
                bool isSt = cls.FieldIsStatic.ContainsKey(kv.Key) && cls.FieldIsStatic[kv.Key];
                sb.Append("{\"n\":\"").Append(Escape(kv.Key)).Append("\",\"o\":\"0x").Append(kv.Value.ToString("X")).Append("\",\"s\":").Append(isSt ? "true" : "false");
                if (isSt)
                {
                    long val = mono.ReadStaticPtr(cls, kv.Key);
                    sb.Append(",\"v\":\"").Append(val.ToString("X")).Append("\"");
                }
                sb.Append('}');
            }
            sb.Append("]}");
            Console.WriteLine(sb.ToString());
        }

        private static void RunArena(MonoInspector mono)
        {
            // Calibrate _vtableDataOff via CollectionManager.s_instance first
            mono.FindClass("CollectionManager");
            MonoClassInfo dispCls = mono.FindClass("DraftDisplay");
            MonoClassInfo draftCls = mono.FindClass("DraftManager");
            if (dispCls == null || draftCls == null)
            {
                WriteJsonError("draft_classes_not_found");
                return;
            }

            long dispInst = mono.ReadStaticPtr(dispCls, "s_instance");
            if (dispInst <= 0x10000)
            {
                WriteJsonError("draft_display_not_active");
                return;
            }

            // 1. Read offered choices (DraftDisplay.m_choices -> List<DraftChoice>)
            var choices = new List<string>();
            MonoClassInfo choiceCls = mono.FindClass("DraftChoice");
            long choicesList = mono.ReadInstancePtr(dispInst, dispCls, "m_choices");
            if (choiceCls != null && choicesList > 0x10000)
            {
                foreach (long item in mono.ReadMonoObjectList(choicesList))
                {
                    long cidPtr = mono.ReadInstancePtr(item, choiceCls, "m_cardID");
                    if (cidPtr <= 0x10000) cidPtr = mono.ReadInstancePtr(item, choiceCls, "m_cardId");
                    string cid = mono.ReadMonoString(cidPtr);
                    if (!string.IsNullOrEmpty(cid)) choices.Add(cid);
                }
            }

            // 2. Read full drafted deck from DraftDisplay.m_draftManager -> CollectionDeck
            long draftInst = mono.ReadInstancePtr(dispInst, dispCls, "m_draftManager");
            bool underground = draftInst > 0x10000 && mono.ReadInstanceBool(draftInst, draftCls, "m_undergroundActive");
            string[] mainDeckFields = underground
                ? new[] { "m_undergroundDraftDeck", "m_baseUndergroundDraftDeck", "m_draftDeck", "m_baseDraftDeck" }
                : new[] { "m_draftDeck", "m_baseDraftDeck", "m_undergroundDraftDeck", "m_baseUndergroundDraftDeck" };
            string redraftField = underground ? "m_undergroundRedraftDeck" : "m_redraftDeck";

            var deckIds = new List<string>();
            var redraftIds = new List<string>();
            string heroCardId = "";
            string deckSource = "";
            MonoClassInfo deckCls = mono.FindClass("CollectionDeck");
            MonoClassInfo slotCls = mono.FindClass("CollectionDeckSlot");
            if (draftInst > 0x10000 && deckCls != null && slotCls != null)
            {
                foreach (string field in mainDeckFields)
                {
                    long deckPtr = mono.ReadInstancePtr(draftInst, draftCls, field);
                    if (deckPtr <= 0x10000) continue;
                    var ids = ReadCollectionDeckCards(mono, deckPtr, deckCls, slotCls, out heroCardId);
                    if (ids.Count > 0)
                    {
                        deckIds = ids;
                        deckSource = field;
                        break;
                    }
                }
                long redraftPtr = mono.ReadInstancePtr(draftInst, draftCls, redraftField);
                if (redraftPtr > 0x10000)
                {
                    string ignoreHero;
                    redraftIds = ReadCollectionDeckCards(mono, redraftPtr, deckCls, slotCls, out ignoreHero);
                }
            }

            var sb = new StringBuilder();
            sb.Append("{\"ok\":true,\"mode\":\"arena\"");
            sb.Append(",\"underground\":").Append(underground ? "true" : "false");
            sb.Append(",\"deckSource\":\"").Append(Escape(deckSource)).Append("\"");
            sb.Append(",\"heroCardId\":\"").Append(Escape(heroCardId)).Append("\"");
            sb.Append(",\"choices\":[");
            for (int i = 0; i < choices.Count; i++)
            {
                if (i > 0) sb.Append(',');
                sb.Append('"').Append(Escape(choices[i])).Append('"');
            }
            sb.Append("],\"deckCardIds\":[");
            for (int i = 0; i < deckIds.Count; i++)
            {
                if (i > 0) sb.Append(',');
                sb.Append('"').Append(Escape(deckIds[i])).Append('"');
            }
            sb.Append("],\"redraftCardIds\":[");
            for (int i = 0; i < redraftIds.Count; i++)
            {
                if (i > 0) sb.Append(',');
                sb.Append('"').Append(Escape(redraftIds[i])).Append('"');
            }
            sb.Append("]}");
            Console.WriteLine(sb.ToString());
        }

        internal static List<string> ReadCollectionDeckCards(MonoInspector mono, long deckPtr, MonoClassInfo deckCls, MonoClassInfo slotCls, out string heroCardId)
        {
            var deckIds = new List<string>();
            long heroPtr = mono.ReadInstancePtr(deckPtr, deckCls, "HeroCardID");
            if (heroPtr <= 0x10000) heroPtr = mono.ReadInstancePtr(deckPtr, deckCls, "m_heroCardID");
            heroCardId = mono.ReadMonoString(heroPtr) ?? "";

            long slotsList = mono.ReadInstancePtr(deckPtr, deckCls, "m_slots");
            if (slotsList <= 0x10000) return deckIds;
            foreach (long slot in mono.ReadMonoObjectList(slotsList))
            {
                long cidPtr = mono.ReadInstancePtr(slot, slotCls, "m_cardId");
                if (cidPtr <= 0x10000) cidPtr = mono.ReadInstancePtr(slot, slotCls, "CardID");
                if (cidPtr <= 0x10000) cidPtr = mono.ReadInstancePtr(slot, slotCls, "m_cardID");
                string cid = mono.ReadMonoString(cidPtr);
                if (string.IsNullOrEmpty(cid)) continue;
                int count = ReadSlotCount(mono, slot, slotCls);
                for (int c = 0; c < Math.Min(count, 10); c++) deckIds.Add(cid);
            }
            return deckIds;
        }

        private static int SumIntArray(ProcessMem mem, long arrAddr, int limit)
        {
            if (arrAddr <= 0x100000 || arrAddr >= 0x7FFFFFFFFFFF) return 0;
            int arrLen = mem.ReadInt32(arrAddr + 0x18);
            if (arrLen <= 0 || arrLen > 64) return 0;
            int cnt = (limit > 0 && limit <= arrLen) ? limit : Math.Min(arrLen, 16);
            int sum = 0;
            for (int i = 0; i < cnt; i++)
            {
                int v = mem.ReadInt32(arrAddr + 0x20 + i * 4L);
                if (v > 0 && v < 100) sum += v;
            }
            return sum;
        }

        private static int SumDictEntries(ProcessMem mem, long entriesAddr, int usedLimit)
        {
            if (entriesAddr <= 0x100000 || entriesAddr >= 0x7FFFFFFFFFFF) return 0;
            int arrLen = mem.ReadInt32(entriesAddr + 0x18);
            if (arrLen <= 0 || arrLen > 64) return 0;
            int cnt = (usedLimit > 0 && usedLimit <= arrLen) ? usedLimit : Math.Min(arrLen, 16);
            int sum = 0;
            for (int i = 0; i < cnt; i++)
            {
                long eAddr = entriesAddr + 0x20 + i * 16L;
                int hash = mem.ReadInt32(eAddr);
                if (hash < 0) continue;
                int v = mem.ReadInt32(eAddr + 12L);
                if (v > 0 && v < 100) sum += v;
            }
            return sum;
        }

        internal static int ReadSlotCount(MonoInspector mono, long slotAddr, MonoClassInfo slotCls)
        {
            long rawPtr = mono.ReadInstancePtr(slotAddr, slotCls, "m_count");
            MonoClassInfo cntCls = (rawPtr > 0x100000 && rawPtr < 0x7FFFFFFFFFFF)
                ? mono.InspectObjectClass(rawPtr)
                : null;

            if (cntCls != null)
            {
                ProcessMem mem = mono.Mem;
                // 1) Metadata-exact Blizzard Map<TAG_PREMIUM, int> (valueSlots + linkSlots + touchedSlots)
                if (cntCls.FieldOffsets.ContainsKey("valueSlots"))
                {
                    long valSlots = mono.ReadInstancePtr(rawPtr, cntCls, "valueSlots");
                    long linkSlots = mono.ReadInstancePtr(rawPtr, cntCls, "linkSlots");
                    int touched = mono.ReadInstanceInt(rawPtr, cntCls, "touchedSlots");
                    if (valSlots > 0x100000 && valSlots < 0x7FFFFFFFFFFF)
                    {
                        int vLen = mem.ReadInt32(valSlots + 0x18);
                        int lLen = (linkSlots > 0x100000 && linkSlots < 0x7FFFFFFFFFFF) ? mem.ReadInt32(linkSlots + 0x18) : 0;
                        if (vLen > 0 && vLen <= 64)
                        {
                            int cnt = (touched > 0 && touched <= vLen) ? touched : Math.Min(vLen, 16);
                            int activeSum = 0;
                            int rawSum = 0;
                            for (int i = 0; i < cnt; i++)
                            {
                                int v = mem.ReadInt32(valSlots + 0x20 + i * 4L);
                                if (v <= 0 || v >= 100) continue;
                                rawSum += v;
                                if (lLen >= cnt)
                                {
                                    int linkHash = mem.ReadInt32(linkSlots + 0x20 + i * 8L);
                                    if ((linkHash & unchecked((int)0x80000000)) != 0) activeSum += v;
                                }
                            }
                            int resolved = activeSum > 0 ? activeSum : rawSum;
                            if (resolved > 0) return resolved;
                        }
                    }
                }

                // 2) Metadata-exact BCL Dictionary<TAG_PREMIUM, int> (_entries / entries, 16B Entry stride)
                if (cntCls.FieldOffsets.ContainsKey("_entries") || cntCls.FieldOffsets.ContainsKey("entries"))
                {
                    string entField = cntCls.FieldOffsets.ContainsKey("_entries") ? "_entries" : "entries";
                    string cntField = cntCls.FieldOffsets.ContainsKey("_count") ? "_count" : "count";
                    string freeField = cntCls.FieldOffsets.ContainsKey("_freeCount") ? "_freeCount" : "freeCount";
                    long entriesArr = mono.ReadInstancePtr(rawPtr, cntCls, entField);
                    int used = mono.ReadInstanceInt(rawPtr, cntCls, cntField) + Math.Max(0, mono.ReadInstanceInt(rawPtr, cntCls, freeField));
                    int dictSum = SumDictEntries(mem, entriesArr, used);
                    if (dictSum > 0) return dictSum;
                }

                // 3) Metadata-exact List<int> (_items + _size)
                if (cntCls.FieldOffsets.ContainsKey("_items"))
                {
                    long itemsArr = mono.ReadInstancePtr(rawPtr, cntCls, "_items");
                    int size = mono.ReadInstanceInt(rawPtr, cntCls, "_size");
                    if (size > 0 && size <= 32)
                    {
                        int listSum = SumIntArray(mem, itemsArr, size);
                        if (listSum > 0) return listSum;
                    }
                }

                // 4) Direct Int32[] or uninflated generic structural fallback by runtime class name
                string cname = cntCls.Name ?? "";
                if (cname == "Int32[]")
                {
                    int arrSum = SumIntArray(mem, rawPtr, 0);
                    if (arrSum > 0) return arrSum;
                }
                else if (cname.StartsWith("Map", StringComparison.Ordinal))
                {
                    // Skip +0x10 (int[] table buckets) and TAG_PREMIUM[] keySlots; locate actual Int32[] valueSlots at +0x20..+0x30
                    for (int off = 0x20; off <= 0x30; off += 8)
                    {
                        long candArr = mem.ReadPtr(rawPtr + off);
                        MonoClassInfo arrCls = mono.InspectObjectClass(candArr);
                        if (arrCls == null || arrCls.Name != "Int32[]") continue;
                        int vLen = mem.ReadInt32(candArr + 0x18);
                        int t1 = mem.ReadInt32(rawPtr + off + 8);
                        int t2 = mem.ReadInt32(rawPtr + off + 16);
                        int touched = (t1 > 0 && t1 <= vLen) ? t1 : ((t2 > 0 && t2 <= vLen) ? t2 : 0);
                        int mapSum = SumIntArray(mem, candArr, touched);
                        if (mapSum > 0) return mapSum;
                    }
                }
                else if (cname.StartsWith("Dictionary", StringComparison.Ordinal))
                {
                    int dictSum = SumDictEntries(mem, mem.ReadPtr(rawPtr + 0x18), 0);
                    if (dictSum > 0) return dictSum;
                }
                else if (cname.StartsWith("List", StringComparison.Ordinal))
                {
                    int size = mem.ReadInt32(rawPtr + 0x18);
                    if (size > 0 && size <= 32)
                    {
                        int listSum = SumIntArray(mem, mem.ReadPtr(rawPtr + 0x10), size);
                        if (listSum > 0) return listSum;
                    }
                }
                return 1;
            }

            // Primitive int fallback (only reached when m_count is not a managed heap reference)
            int direct = mono.ReadInstanceInt(slotAddr, slotCls, "m_count");
            if (direct <= 0 || direct >= 100) direct = mono.ReadInstanceInt(slotAddr, slotCls, "<Count>k__BackingField");
            return direct > 0 && direct < 100 ? direct : 1;
        }

        private static string Escape(string s)
        {
            if (string.IsNullOrEmpty(s)) return "";
            return s.Replace("\\", "\\\\").Replace("\"", "\\\"").Replace("\r", "").Replace("\n", "");
        }

        private static void WriteJsonError(string reason)
        {
            Console.WriteLine("{\"ok\":false,\"reason\":\"" + Escape(reason) + "\"}");
        }
    }
}
