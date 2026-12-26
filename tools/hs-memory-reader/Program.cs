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
                if (mode == "arena")
                {
                    RunArena(mono);
                    return 0;
                }
                WriteJsonError("unsupported_mode:" + mode);
                return 0;
            }
        }

        private static void RunProbe(MonoInspector mono)
        {
            MonoClassInfo draft = mono.FindClass("DraftManager");
            MonoClassInfo coll = mono.FindClass("CollectionManager");
            MonoClassInfo deckPicker = mono.FindClass("DeckPickerTrayDisplay");
            var sb = new StringBuilder();
            sb.Append("{\"ok\":true,\"mode\":\"probe\"");
            sb.Append(",\"monoBase\":\"").Append(mono.MonoBase.ToString("X")).Append("\"");
            sb.Append(",\"rootDomain\":\"").Append(mono.RootDomain.ToString("X")).Append("\"");
            sb.Append(",\"assemblyImage\":\"").Append(mono.AssemblyCSharpImage.ToString("X")).Append("\"");
            sb.Append(",\"classes\":{");
            sb.Append("\"DraftManager\":").Append(draft != null ? draft.FieldOffsets.Count : -1);
            sb.Append(",\"CollectionManager\":").Append(coll != null ? coll.FieldOffsets.Count : -1);
            sb.Append(",\"DeckPickerTrayDisplay\":").Append(deckPicker != null ? deckPicker.FieldOffsets.Count : -1);
            sb.Append("}}");
            Console.WriteLine(sb.ToString());
        }

        private static void RunArena(MonoInspector mono)
        {
            MonoClassInfo draftCls = mono.FindClass("DraftManager");
            if (draftCls == null)
            {
                WriteJsonError("draft_manager_class_not_found");
                return;
            }
            long inst = mono.ReadStaticPtr(draftCls, "s_instance");
            if (inst <= 0x10000)
            {
                WriteJsonError("draft_manager_not_active");
                return;
            }

            // 1. Read offered choices (DraftManager.m_choices -> List<DraftChoice>)
            var choices = new List<string>();
            MonoClassInfo choiceCls = mono.FindClass("DraftChoice");
            long choicesList = mono.ReadInstancePtr(inst, draftCls, "m_choices");
            if (choiceCls != null && choicesList > 0x10000)
            {
                foreach (long item in mono.ReadMonoObjectList(choicesList))
                {
                    long cidPtr = mono.ReadInstancePtr(item, choiceCls, "m_cardID");
                    string cid = mono.ReadMonoString(cidPtr);
                    if (!string.IsNullOrEmpty(cid)) choices.Add(cid);
                }
            }

            // 2. Read full drafted deck (DraftManager.m_draftDeck -> CollectionDeck)
            var deckIds = new List<string>();
            string heroCardId = "";
            MonoClassInfo deckCls = mono.FindClass("CollectionDeck");
            MonoClassInfo slotCls = mono.FindClass("CollectionDeckSlot");
            long draftDeck = mono.ReadInstancePtr(inst, draftCls, "m_draftDeck");
            if (deckCls != null && draftDeck > 0x10000)
            {
                long heroPtr = mono.ReadInstancePtr(draftDeck, deckCls, "HeroCardID");
                if (heroPtr <= 0x10000) heroPtr = mono.ReadInstancePtr(draftDeck, deckCls, "m_heroCardID");
                heroCardId = mono.ReadMonoString(heroPtr) ?? "";

                long slotsList = mono.ReadInstancePtr(draftDeck, deckCls, "m_slots");
                if (slotCls != null && slotsList > 0x10000)
                {
                    foreach (long slot in mono.ReadMonoObjectList(slotsList))
                    {
                        long cidPtr = mono.ReadInstancePtr(slot, slotCls, "m_cardId");
                        if (cidPtr <= 0x10000) cidPtr = mono.ReadInstancePtr(slot, slotCls, "CardID");
                        string cid = mono.ReadMonoString(cidPtr);
                        if (string.IsNullOrEmpty(cid)) continue;
                        int count = mono.ReadInstanceInt(slot, slotCls, "m_count");
                        if (count <= 0) count = 1;
                        for (int c = 0; c < Math.Min(count, 10); c++) deckIds.Add(cid);
                    }
                }
            }

            var sb = new StringBuilder();
            sb.Append("{\"ok\":true,\"mode\":\"arena\"");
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
            sb.Append("]}");
            Console.WriteLine(sb.ToString());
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
