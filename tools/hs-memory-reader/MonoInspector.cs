using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Text;

namespace HsMemoryReader
{
    internal sealed class MonoClassInfo
    {
        public long Address;
        public string Name;
        public string Namespace;
        public long StaticDataPtr;
        public Dictionary<string, int> FieldOffsets = new Dictionary<string, int>(StringComparer.Ordinal);
        public Dictionary<string, bool> FieldIsStatic = new Dictionary<string, bool>(StringComparer.Ordinal);
    }

    /// <summary>
    /// Self-calibrating 64-bit Unity Mono (mono-2.0-bdwgc.dll) read-only metadata walker.
    /// Automatically discovers domain_assemblies, assembly->image, image->name, and class_cache offsets
    /// at runtime so it survives Unity runtime updates cleanly.
    /// </summary>
    internal sealed class MonoInspector
    {
        private readonly ProcessMem _mem;
        internal ProcessMem Mem { get { return _mem; } }
        public long MonoBase { get; private set; }
        public long RootDomain { get; private set; }
        public long AssemblyCSharpImage { get; private set; }
        public string DiscoveredOffsets { get; private set; }

        private int _domAssmOff = 0xA0;
        private int _assmImgOff = 0x60;
        private int _classCacheOff = -1;
        private int _classNameOff = 0x48;
        private int _classNsOff = 0x50;
        private int _classNextOff = 0x108;
        private int _runtimeInfoOff = 0xD0;
        private int _vtableDataOff = 0x48;
        public int VtableDataOff { get { return _vtableDataOff; } }

        private const int HASHTABLE_SIZE_OFFSET = 0x18;
        private const int HASHTABLE_TABLE_OFFSET = 0x20;
        private const int CLASS_FIELD_COUNT_OFFSET = 0x100;
        private const int CLASS_FIELDS_OFFSET = 0x98;
        private const int FIELD_SIZE = 0x20;
        private const int FIELD_TYPE_OFFSET = 0x00;
        private const int FIELD_NAME_OFFSET = 0x08;
        private const int FIELD_OFFSET_OFFSET = 0x18;
        private const int TYPE_ATTRS_OFFSET = 0x08;

        private const int MONO_STRING_LEN_OFFSET = 0x10;
        private const int MONO_STRING_CHARS_OFFSET = 0x14;
        private const int MONO_ARRAY_LEN_OFFSET = 0x18;
        private const int MONO_ARRAY_FIRST_OFFSET = 0x20;

        private readonly Dictionary<string, MonoClassInfo> _classCache = new Dictionary<string, MonoClassInfo>(StringComparer.Ordinal);
        private readonly Dictionary<long, MonoClassInfo> _addrClassCache = new Dictionary<long, MonoClassInfo>();

        public MonoInspector(ProcessMem mem)
        {
            _mem = mem;
        }

        public bool Initialize(out string error)
        {
            error = null;
            ProcessModule monoMod = _mem.FindModule("mono-2.0-bdwgc.dll");
            if (monoMod == null)
            {
                error = "mono_module_not_found";
                return false;
            }
            MonoBase = monoMod.BaseAddress.ToInt64();
            long fnAddr = _mem.FindExportAddress(MonoBase, "mono_get_root_domain");
            if (fnAddr == 0)
            {
                error = "mono_get_root_domain_not_found";
                return false;
            }
            RootDomain = ResolveRootDomainFromFunction(fnAddr);
            if (RootDomain == 0)
            {
                error = "root_domain_resolve_failed";
                return false;
            }
            AssemblyCSharpImage = FindAssemblyImage("Assembly-CSharp");
            if (AssemblyCSharpImage == 0)
            {
                error = "assembly_csharp_not_found";
                return false;
            }
            CalibrateClassCache();
            return true;
        }

        private long ResolveRootDomainFromFunction(long fnAddr)
        {
            byte[] code = _mem.ReadBytes(fnAddr, 24);
            if (code == null) return 0;
            for (int i = 0; i <= code.Length - 7; i++)
            {
                if (code[i] == 0x48 && code[i + 1] == 0x8B && code[i + 2] == 0x05)
                {
                    int disp = BitConverter.ToInt32(code, i + 3);
                    long ptrAddr = fnAddr + i + 7 + disp;
                    long domain = _mem.ReadPtr(ptrAddr);
                    if (domain > 0x10000) return domain;
                }
            }
            return 0;
        }

        private static bool IsValidPtr(long p)
        {
            return p > 0x100000 && p < 0x7FFFFFFFFFFF;
        }

        private long FindAssemblyImage(string targetName)
        {
            int[] imgOffs = new[] { 0x60, 0x58, 0x68, 0x50, 0x70, 0x48 };
            int[] nameOffs = new[] { 0x18, 0x10, 0x20, 0x28, 0x30 };

            for (int domOff = 0x50; domOff <= 0x1B0; domOff += 8)
            {
                long head = _mem.ReadPtr(RootDomain + domOff);
                if (!IsValidPtr(head)) continue;

                long node = head;
                int guard = 0;
                while (IsValidPtr(node) && guard++ < 400)
                {
                    long assembly = _mem.ReadPtr(node);
                    long next = _mem.ReadPtr(node + 8);
                    if (IsValidPtr(assembly))
                    {
                        foreach (int imgOff in imgOffs)
                        {
                            long img = _mem.ReadPtr(assembly + imgOff);
                            if (!IsValidPtr(img)) continue;
                            foreach (int nameOff in nameOffs)
                            {
                                long namePtr = _mem.ReadPtr(img + nameOff);
                                if (!IsValidPtr(namePtr)) continue;
                                string name = _mem.ReadAsciiZ(namePtr, 96);
                                if (name != null &&
                                    name.IndexOf(targetName, StringComparison.OrdinalIgnoreCase) >= 0 &&
                                    name.IndexOf("Firstpass", StringComparison.OrdinalIgnoreCase) < 0)
                                {
                                    _domAssmOff = domOff;
                                    _assmImgOff = imgOff;
                                    DiscoveredOffsets = string.Format("dom=0x{0:X},img=0x{1:X},name=0x{2:X}", domOff, imgOff, nameOff);
                                    return img;
                                }
                            }
                        }
                    }
                    if (next == 0) break;
                    node = next;
                }
            }
            return 0;
        }

        private void CalibrateClassCache()
        {
            int[] nameOffs = new[] { 0x48, 0x40, 0x50, 0x38, 0x58 };
            for (int off = 0x380; off <= 0x600; off += 8)
            {
                long ht = AssemblyCSharpImage + off;
                int size = _mem.ReadInt32(ht + HASHTABLE_SIZE_OFFSET);
                long table = _mem.ReadPtr(ht + HASHTABLE_TABLE_OFFSET);
                if (size < 64 || size > 65536 || !IsValidPtr(table)) continue;

                int sampleHits = 0;
                foreach (int nOff in nameOffs)
                {
                    sampleHits = 0;
                    int scanMax = Math.Min(size, 64);
                    for (int i = 0; i < scanMax; i++)
                    {
                        long cls = _mem.ReadPtr(table + i * 8L);
                        if (!IsValidPtr(cls)) continue;
                        long np = _mem.ReadPtr(cls + nOff);
                        if (!IsValidPtr(np)) continue;
                        string n = _mem.ReadAsciiZ(np, 48);
                        if (!string.IsNullOrEmpty(n) && char.IsLetter(n[0])) sampleHits++;
                    }
                    if (sampleHits >= 8)
                    {
                        _classCacheOff = off;
                        _classNameOff = nOff;
                        _classNsOff = nOff + 8;
                        CalibrateNextClassOffset(table, size);
                        DiscoveredOffsets += string.Format(",cache=0x{0:X},cname=0x{1:X},next=0x{2:X},size={3}", off, nOff, _classNextOff, size);
                        return;
                    }
                }
            }
        }

        private void CalibrateNextClassOffset(long table, int size)
        {
            int bestOff = _classNextOff;
            int bestHits = -1;
            int scanMax = Math.Min(size, 256);
            for (int cand = 0xE8; cand <= 0x150; cand += 8)
            {
                if (cand == _classNameOff || cand == _classNsOff || cand == CLASS_FIELDS_OFFSET || cand == _runtimeInfoOff)
                    continue;
                int hits = 0;
                for (int i = 0; i < scanMax; i++)
                {
                    long cls = _mem.ReadPtr(table + i * 8L);
                    if (!IsValidPtr(cls)) continue;
                    long nxt = _mem.ReadPtr(cls + cand);
                    if (!IsValidPtr(nxt) || nxt == cls) continue;
                    long np = _mem.ReadPtr(nxt + _classNameOff);
                    if (!IsValidPtr(np)) continue;
                    string n = _mem.ReadAsciiZ(np, 48);
                    if (!string.IsNullOrEmpty(n) && char.IsLetter(n[0])) hits++;
                }
                if (hits > bestHits)
                {
                    bestHits = hits;
                    bestOff = cand;
                }
            }
            if (bestHits > 0) _classNextOff = bestOff;
        }

        private long ResolveStaticDataPtr(long clsAddr, Dictionary<string, int> fieldOffsets)
        {
            int[] rtCandidates = new[] { _runtimeInfoOff, 0xD0, 0xD8, 0xC8, 0xE0, 0xC0 };
            long vtable = 0;
            foreach (int rtOff in rtCandidates)
            {
                long rt = _mem.ReadPtr(clsAddr + rtOff);
                if (!IsValidPtr(rt)) continue;
                long vt = _mem.ReadPtr(rt + 0x08);
                if (!IsValidPtr(vt)) continue;
                if (_mem.ReadPtr(vt) == clsAddr)
                {
                    _runtimeInfoOff = rtOff;
                    vtable = vt;
                    break;
                }
            }
            if (vtable == 0) return 0;

            // Exact self-verifying invariant: *( *(vtable + vdOff) + s_instance_off ) -> MonoObject->vtable == vtable!
            int instOff = -1;
            if (fieldOffsets != null)
            {
                if (!fieldOffsets.TryGetValue("s_instance", out instOff))
                {
                    foreach (var kv in fieldOffsets)
                    {
                        if (kv.Key.IndexOf("instance", StringComparison.OrdinalIgnoreCase) >= 0) { instOff = kv.Value; break; }
                    }
                }
            }
            if (instOff >= 0)
            {
                for (int vdOff = 0x18; vdOff <= 0xA0; vdOff += 8)
                {
                    long data = _mem.ReadPtr(vtable + vdOff);
                    if (!IsValidPtr(data)) continue;
                    long obj = _mem.ReadPtr(data + instOff);
                    if (IsValidPtr(obj) && _mem.ReadPtr(obj) == vtable)
                    {
                        _vtableDataOff = vdOff;
                        return data;
                    }
                }
            }
            long fallback = _mem.ReadPtr(vtable + _vtableDataOff);
            return IsValidPtr(fallback) ? fallback : 0;
        }

        public MonoClassInfo FindClass(string className)
        {
            return FindClassInImage(AssemblyCSharpImage, className);
        }

        public MonoClassInfo FindClassAnyAssembly(string className)
        {
            MonoClassInfo info = FindClassInImage(AssemblyCSharpImage, className);
            if (info != null) return info;
            if (!IsValidPtr(RootDomain) || _classCacheOff < 0) return null;

            long node = _mem.ReadPtr(RootDomain + _domAssmOff);
            int guard = 0;
            while (IsValidPtr(node) && guard++ < 400)
            {
                long assembly = _mem.ReadPtr(node);
                long next = _mem.ReadPtr(node + 8);
                if (IsValidPtr(assembly))
                {
                    long img = _mem.ReadPtr(assembly + _assmImgOff);
                    if (IsValidPtr(img) && img != AssemblyCSharpImage)
                    {
                        info = FindClassInImage(img, className);
                        if (info != null) return info;
                    }
                }
                if (next == 0) break;
                node = next;
            }
            return null;
        }

        private MonoClassInfo FindClassInImage(long imageAddr, string className)
        {
            MonoClassInfo cached;
            if (_classCache.TryGetValue(className, out cached)) return cached;
            if (_classCacheOff < 0 || !IsValidPtr(imageAddr)) return null;

            long ht = imageAddr + _classCacheOff;
            int size = _mem.ReadInt32(ht + HASHTABLE_SIZE_OFFSET);
            long table = _mem.ReadPtr(ht + HASHTABLE_TABLE_OFFSET);
            if (size <= 0 || size > 65536 || !IsValidPtr(table)) return null;

            for (int i = 0; i < size; i++)
            {
                long cls = _mem.ReadPtr(table + i * 8L);
                int chainGuard = 0;
                while (IsValidPtr(cls) && chainGuard++ < 64)
                {
                    long namePtr = _mem.ReadPtr(cls + _classNameOff);
                    string name = IsValidPtr(namePtr) ? _mem.ReadAsciiZ(namePtr, 80) : null;
                    if (name == className)
                    {
                        MonoClassInfo info = LoadClassInfo(cls, name);
                        _classCache[className] = info;
                        return info;
                    }
                    cls = _mem.ReadPtr(cls + _classNextOff);
                }
            }
            return null;
        }

        private MonoClassInfo LoadClassInfo(long clsAddr, string name, bool resolveStatic = true)
        {
            var info = new MonoClassInfo
            {
                Address = clsAddr,
                Name = name,
                Namespace = _mem.ReadAsciiZ(_mem.ReadPtr(clsAddr + _classNsOff), 80) ?? ""
            };

            int fieldCount = _mem.ReadInt32(clsAddr + CLASS_FIELD_COUNT_OFFSET);
            long fieldsPtr = _mem.ReadPtr(clsAddr + CLASS_FIELDS_OFFSET);
            if (fieldCount > 0 && fieldCount < 512 && IsValidPtr(fieldsPtr))
            {
                for (int i = 0; i < fieldCount; i++)
                {
                    long fAddr = fieldsPtr + i * FIELD_SIZE;
                    long fNamePtr = _mem.ReadPtr(fAddr + FIELD_NAME_OFFSET);
                    string fName = IsValidPtr(fNamePtr) ? _mem.ReadAsciiZ(fNamePtr, 80) : null;
                    if (string.IsNullOrEmpty(fName)) continue;
                    int fOff = _mem.ReadInt32(fAddr + FIELD_OFFSET_OFFSET);
                    long fType = _mem.ReadPtr(fAddr + FIELD_TYPE_OFFSET);
                    ushort attrs = IsValidPtr(fType) ? _mem.ReadUInt16(fType + TYPE_ATTRS_OFFSET) : (ushort)0;
                    bool isStatic = (attrs & 0x0010) != 0;
                    info.FieldOffsets[fName] = fOff;
                    info.FieldIsStatic[fName] = isStatic;
                }
            }
            if (resolveStatic) info.StaticDataPtr = ResolveStaticDataPtr(clsAddr, info.FieldOffsets);
            return info;
        }

        public MonoClassInfo InspectObjectClass(long objAddr)
        {
            long clsAddr = GetObjectClassAddress(objAddr);
            if (!IsValidPtr(clsAddr)) return null;
            MonoClassInfo cached;
            if (_addrClassCache.TryGetValue(clsAddr, out cached)) return cached;
            long namePtr = _mem.ReadPtr(clsAddr + _classNameOff);
            if (!IsValidPtr(namePtr)) return null;
            string name = _mem.ReadAsciiZ(namePtr, 80);
            if (string.IsNullOrEmpty(name) || !(char.IsLetter(name[0]) || name[0] == '<')) return null;
            MonoClassInfo info = LoadClassInfo(clsAddr, name, false);
            _addrClassCache[clsAddr] = info;
            return info;
        }

        public long ReadStaticPtr(MonoClassInfo cls, string fieldName)
        {
            int off;
            if (cls == null || !IsValidPtr(cls.StaticDataPtr) || !cls.FieldOffsets.TryGetValue(fieldName, out off))
                return 0;
            return _mem.ReadPtr(cls.StaticDataPtr + off);
        }

        public long ReadInstancePtr(long objAddr, MonoClassInfo cls, string fieldName)
        {
            int off;
            if (!IsValidPtr(objAddr) || cls == null || !cls.FieldOffsets.TryGetValue(fieldName, out off))
                return 0;
            return _mem.ReadPtr(objAddr + off);
        }

        public int ReadInstanceInt(long objAddr, MonoClassInfo cls, string fieldName)
        {
            int off;
            if (!IsValidPtr(objAddr) || cls == null || !cls.FieldOffsets.TryGetValue(fieldName, out off))
                return 0;
            return _mem.ReadInt32(objAddr + off);
        }

        public bool ReadInstanceBool(long objAddr, MonoClassInfo cls, string fieldName)
        {
            int off;
            if (!IsValidPtr(objAddr) || cls == null || !cls.FieldOffsets.TryGetValue(fieldName, out off))
                return false;
            byte[] b = _mem.ReadBytes(objAddr + off, 1);
            return b != null && b.Length > 0 && b[0] != 0;
        }

        public long ReadInstanceInt64(long objAddr, MonoClassInfo cls, string fieldName)
        {
            int off;
            if (!IsValidPtr(objAddr) || cls == null || !cls.FieldOffsets.TryGetValue(fieldName, out off))
                return 0;
            return _mem.ReadPtr(objAddr + off);
        }

        public long GetObjectClassAddress(long objAddr)
        {
            if (!IsValidPtr(objAddr)) return 0;
            long vt = _mem.ReadPtr(objAddr);
            return IsValidPtr(vt) ? _mem.ReadPtr(vt) : 0;
        }

        public string ReadMonoString(long strAddr)
        {
            if (!IsValidPtr(strAddr)) return null;
            int len = _mem.ReadInt32(strAddr + MONO_STRING_LEN_OFFSET);
            if (len <= 0 || len > 512) return "";
            byte[] bytes = _mem.ReadBytes(strAddr + MONO_STRING_CHARS_OFFSET, len * 2);
            return bytes == null ? null : Encoding.Unicode.GetString(bytes);
        }

        public List<long> ReadMonoObjectList(long listAddr, int maxItems = 200)
        {
            var result = new List<long>();
            if (!IsValidPtr(listAddr)) return result;
            long itemsArr = _mem.ReadPtr(listAddr + 0x10);
            int size = _mem.ReadInt32(listAddr + 0x18);
            if (!IsValidPtr(itemsArr) || size <= 0 || size > maxItems) return result;
            int arrLen = _mem.ReadInt32(itemsArr + MONO_ARRAY_LEN_OFFSET);
            int count = Math.Min(size, Math.Max(0, arrLen));
            for (int i = 0; i < count; i++)
            {
                long elem = _mem.ReadPtr(itemsArr + MONO_ARRAY_FIRST_OFFSET + i * 8L);
                if (IsValidPtr(elem)) result.Add(elem);
            }
            return result;
        }
    }
}
