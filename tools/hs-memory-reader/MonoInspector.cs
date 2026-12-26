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
    /// Minimal 64-bit Unity Mono (mono-2.0-bdwgc.dll) read-only metadata walker.
    /// Locates MonoRootDomain via mono_get_root_domain RIP-relative instruction, walks Assembly-CSharp,
    /// and reads fields/strings/lists without hardcoded game-version static addresses.
    /// </summary>
    internal sealed class MonoInspector
    {
        private readonly ProcessMem _mem;
        public long MonoBase { get; private set; }
        public long RootDomain { get; private set; }
        public long AssemblyCSharpImage { get; private set; }

        // Standard 64-bit Unity Mono (mono-2.0-bdwgc.dll) struct offsets (matches UnitySpy x64 layout)
        private const int DOMAIN_ASSEMBLIES_OFFSET = 0xA0;
        private const int ASSEMBLY_IMAGE_OFFSET = 0x60;
        private const int IMAGE_NAME_OFFSET = 0x18;
        private const int IMAGE_CLASS_CACHE_OFFSET = 0x4C0; // MonoInternalHashTable
        private const int HASHTABLE_SIZE_OFFSET = 0x18;
        private const int HASHTABLE_TABLE_OFFSET = 0x20;

        private const int CLASS_NAME_OFFSET = 0x48;
        private const int CLASS_NAMESPACE_OFFSET = 0x50;
        private const int CLASS_FIELD_COUNT_OFFSET = 0x100;
        private const int CLASS_FIELDS_OFFSET = 0x98;
        private const int CLASS_RUNTIME_INFO_OFFSET = 0xD0;
        private const int CLASS_NEXT_CACHE_OFFSET = 0x108;
        private const int FIELD_SIZE = 0x20;
        private const int FIELD_TYPE_OFFSET = 0x00;
        private const int FIELD_NAME_OFFSET = 0x08;
        private const int FIELD_OFFSET_OFFSET = 0x18;
        private const int TYPE_ATTRS_OFFSET = 0x08;
        private const int VTABLE_DATA_OFFSET = 0x48;

        private const int MONO_STRING_LEN_OFFSET = 0x10;
        private const int MONO_STRING_CHARS_OFFSET = 0x14;
        private const int MONO_ARRAY_LEN_OFFSET = 0x18;
        private const int MONO_ARRAY_FIRST_OFFSET = 0x20;

        private readonly Dictionary<string, MonoClassInfo> _classCache = new Dictionary<string, MonoClassInfo>(StringComparer.Ordinal);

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
            return true;
        }

        private long ResolveRootDomainFromFunction(long fnAddr)
        {
            byte[] code = _mem.ReadBytes(fnAddr, 24);
            if (code == null) return 0;
            // Match `48 8B 05 <disp32>` (mov rax, [rip + disp32])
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

        private long FindAssemblyImage(string targetName)
        {
            // Try common MonoDomain.domain_assemblies offsets (0xA0, 0xA8, 0xC8) for cross-Unity resilience
            int[] candidates = new[] { DOMAIN_ASSEMBLIES_OFFSET, 0xA8, 0xC8, 0x98 };
            foreach (int off in candidates)
            {
                long list = _mem.ReadPtr(RootDomain + off);
                int guard = 0;
                while (list > 0x10000 && guard++ < 512)
                {
                    long assembly = _mem.ReadPtr(list);
                    long next = _mem.ReadPtr(list + 8);
                    if (assembly > 0x10000)
                    {
                        long img = _mem.ReadPtr(assembly + ASSEMBLY_IMAGE_OFFSET);
                        if (img > 0x10000)
                        {
                            long namePtr = _mem.ReadPtr(img + IMAGE_NAME_OFFSET);
                            string name = _mem.ReadAsciiZ(namePtr, 96);
                            if (name != null && name.IndexOf(targetName, StringComparison.OrdinalIgnoreCase) >= 0)
                                return img;
                        }
                    }
                    list = next;
                }
            }
            return 0;
        }

        public MonoClassInfo FindClass(string className)
        {
            MonoClassInfo cached;
            if (_classCache.TryGetValue(className, out cached)) return cached;

            int[] cacheOffsets = new[] { IMAGE_CLASS_CACHE_OFFSET, 0x4D0, 0x4E0, 0x4B0 };
            foreach (int cacheOff in cacheOffsets)
            {
                long ht = AssemblyCSharpImage + cacheOff;
                int size = _mem.ReadInt32(ht + HASHTABLE_SIZE_OFFSET);
                long table = _mem.ReadPtr(ht + HASHTABLE_TABLE_OFFSET);
                if (size <= 0 || size > 65536 || table <= 0x10000) continue;

                for (int i = 0; i < size; i++)
                {
                    long cls = _mem.ReadPtr(table + i * 8L);
                    int chainGuard = 0;
                    while (cls > 0x10000 && chainGuard++ < 64)
                    {
                        long namePtr = _mem.ReadPtr(cls + CLASS_NAME_OFFSET);
                        string name = _mem.ReadAsciiZ(namePtr, 80);
                        if (name == className)
                        {
                            MonoClassInfo info = LoadClassInfo(cls, name);
                            _classCache[className] = info;
                            return info;
                        }
                        cls = _mem.ReadPtr(cls + CLASS_NEXT_CACHE_OFFSET);
                    }
                }
            }
            return null;
        }

        private MonoClassInfo LoadClassInfo(long clsAddr, string name)
        {
            var info = new MonoClassInfo
            {
                Address = clsAddr,
                Name = name,
                Namespace = _mem.ReadAsciiZ(_mem.ReadPtr(clsAddr + CLASS_NAMESPACE_OFFSET), 80) ?? ""
            };

            long runtimeInfo = _mem.ReadPtr(clsAddr + CLASS_RUNTIME_INFO_OFFSET);
            if (runtimeInfo > 0x10000)
            {
                long vtable = _mem.ReadPtr(runtimeInfo + 0x08);
                if (vtable > 0x10000)
                    info.StaticDataPtr = _mem.ReadPtr(vtable + VTABLE_DATA_OFFSET);
            }

            int fieldCount = _mem.ReadInt32(clsAddr + CLASS_FIELD_COUNT_OFFSET);
            long fieldsPtr = _mem.ReadPtr(clsAddr + CLASS_FIELDS_OFFSET);
            if (fieldCount > 0 && fieldCount < 512 && fieldsPtr > 0x10000)
            {
                for (int i = 0; i < fieldCount; i++)
                {
                    long fAddr = fieldsPtr + i * FIELD_SIZE;
                    long fNamePtr = _mem.ReadPtr(fAddr + FIELD_NAME_OFFSET);
                    string fName = _mem.ReadAsciiZ(fNamePtr, 80);
                    if (string.IsNullOrEmpty(fName)) continue;
                    int fOff = _mem.ReadInt32(fAddr + FIELD_OFFSET_OFFSET);
                    long fType = _mem.ReadPtr(fAddr + FIELD_TYPE_OFFSET);
                    ushort attrs = fType > 0x10000 ? _mem.ReadUInt16(fType + TYPE_ATTRS_OFFSET) : (ushort)0;
                    bool isStatic = (attrs & 0x0010) != 0; // FIELD_ATTRIBUTE_STATIC
                    info.FieldOffsets[fName] = fOff;
                    info.FieldIsStatic[fName] = isStatic;
                }
            }
            return info;
        }

        public long ReadStaticPtr(MonoClassInfo cls, string fieldName)
        {
            int off;
            if (cls == null || cls.StaticDataPtr <= 0x10000 || !cls.FieldOffsets.TryGetValue(fieldName, out off))
                return 0;
            return _mem.ReadPtr(cls.StaticDataPtr + off);
        }

        public long ReadInstancePtr(long objAddr, MonoClassInfo cls, string fieldName)
        {
            int off;
            if (objAddr <= 0x10000 || cls == null || !cls.FieldOffsets.TryGetValue(fieldName, out off))
                return 0;
            return _mem.ReadPtr(objAddr + off);
        }

        public int ReadInstanceInt(long objAddr, MonoClassInfo cls, string fieldName)
        {
            int off;
            if (objAddr <= 0x10000 || cls == null || !cls.FieldOffsets.TryGetValue(fieldName, out off))
                return 0;
            return _mem.ReadInt32(objAddr + off);
        }

        public string ReadMonoString(long strAddr)
        {
            if (strAddr <= 0x10000) return null;
            int len = _mem.ReadInt32(strAddr + MONO_STRING_LEN_OFFSET);
            if (len <= 0 || len > 512) return "";
            byte[] bytes = _mem.ReadBytes(strAddr + MONO_STRING_CHARS_OFFSET, len * 2);
            return bytes == null ? null : Encoding.Unicode.GetString(bytes);
        }

        /// <summary>
        /// Reads a managed List&lt;T&gt; of reference types (T* elements).
        /// </summary>
        public List<long> ReadMonoObjectList(long listAddr)
        {
            var result = new List<long>();
            if (listAddr <= 0x10000) return result;
            // Standard .NET/Mono List<T>: _items at +0x10, _size at +0x18
            long itemsArr = _mem.ReadPtr(listAddr + 0x10);
            int size = _mem.ReadInt32(listAddr + 0x18);
            if (itemsArr <= 0x10000 || size <= 0 || size > 200) return result;
            int arrLen = _mem.ReadInt32(itemsArr + MONO_ARRAY_LEN_OFFSET);
            int count = Math.Min(size, Math.Max(0, arrLen));
            for (int i = 0; i < count; i++)
            {
                long elem = _mem.ReadPtr(itemsArr + MONO_ARRAY_FIRST_OFFSET + i * 8L);
                if (elem > 0x10000) result.Add(elem);
            }
            return result;
        }
    }
}
