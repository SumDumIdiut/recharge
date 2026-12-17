using System.Linq;
using Mono.Cecil;
using Mono.Cecil.Cil;

namespace Recharge.Patcher
{
    public static partial class Patcher
    {
        private static void PatchZipMotion(ModuleDefinition module, TypeReference bootstrap, string loaderPath)
        {
            using var loader = ModuleDefinition.ReadModule(loaderPath);
            if (loader.GetType(BootstrapType)?.Methods.Any(m => m.Name == "WrapZipMotion" && m.IsPublic && m.IsStatic) != true) return;
            var platform = module.GetType("PlatformMover");
            var motion = platform?.Methods.FirstOrDefault(m => m.Name == "IE_AdvanceToNextState" && m.HasBody && !m.IsStatic
                && m.Parameters.Count == 0 && m.ReturnType.FullName == "System.Collections.IEnumerator");
            if (platform == null || motion == null) return;

            var wrap = Hook(module, bootstrap, "WrapZipMotion", motion.ReturnType);
            wrap.Parameters.Add(new ParameterDefinition(motion.ReturnType));
            wrap.Parameters.Add(new ParameterDefinition(platform));
            var il = motion.Body.GetILProcessor();
            foreach (var ret in motion.Body.Instructions.Where(i => i.OpCode == OpCodes.Ret).ToArray())
            {
                ret.OpCode = OpCodes.Ldarg_0;
                var call = Instruction.Create(OpCodes.Call, wrap);
                il.InsertAfter(ret, call);
                il.InsertAfter(call, Instruction.Create(OpCodes.Ret));
            }
        }
    }
}
