using System.Linq;
using Mono.Cecil;
using Mono.Cecil.Cil;

namespace Recharge.Patcher
{
    public static partial class Patcher
    {
        private static void PatchMomentum(ModuleDefinition module, TypeReference bootstrap, string loaderPath)
        {
            using var loader = ModuleDefinition.ReadModule(loaderPath);
            var exports = loader.GetType(BootstrapType)?.Methods;
            if (exports == null || !exports.Any(m => m.Name == "NativeBoxJumpMomentum" && m.IsPublic && m.IsStatic)
                || !exports.Any(m => m.Name == "NativePlatformMomentum" && m.IsPublic && m.IsStatic)) return;
            var movement = module.GetType("Movement");
            var method = movement?.Methods.FirstOrDefault(m => m.Name == "MovingPlatformMomentumInherit" && m.HasBody
                && !m.IsStatic && m.Parameters.Count == 2 && m.Parameters[0].ParameterType.FullName == "UnityEngine.Vector2"
                && m.Parameters[1].ParameterType.FullName == "System.Boolean" && m.ReturnType.FullName == "System.Void");
            if (method == null) return;
            // Scale the exact vector the native history chose. Its cooldown
            // comparison, applied velocity and recorded velocity all use that vector.
            var stores = method.Body.Instructions.Where(i => i.OpCode == OpCodes.Stfld && i.Operand is FieldReference f && f.Name == "momentum"
                && i.Previous?.Operand is MethodReference add && add.Name == "op_Addition").ToArray();
            if (stores.Length != 1) return;
            var selected = stores[0].Previous.Previous;
            var local = selected.OpCode == OpCodes.Ldloc_0 ? method.Body.Variables[0] : selected.Operand as VariableDefinition;
            if (local == null || local.VariableType.FullName != "UnityEngine.Vector2" || selected.Previous?.Operand is not FieldReference field || field.Name != "momentum") return;
            var cooldown = method.Body.Instructions.FirstOrDefault(i => i.OpCode == OpCodes.Ldfld && i.Operand is FieldReference f && f.Name == "movingPlatformInheritCooldown");
            if (cooldown?.Previous?.OpCode != OpCodes.Ldarg_0) return;
            var vector = method.Parameters[0].ParameterType;
            var box = Hook(module, bootstrap, "NativeBoxJumpMomentum", module.TypeSystem.Boolean);
            box.Parameters.Add(new ParameterDefinition(movement));
            box.Parameters.Add(new ParameterDefinition(module.TypeSystem.Boolean));
            var scale = Hook(module, bootstrap, "NativePlatformMomentum", vector);
            scale.Parameters.Add(new ParameterDefinition(movement));
            scale.Parameters.Add(new ParameterDefinition(vector));
            scale.Parameters.Add(new ParameterDefinition(module.TypeSystem.Boolean));
            ExpandShortBranches(method);
            var il = method.Body.GetILProcessor();
            var first = method.Body.Instructions[0];
            il.InsertBefore(first, Instruction.Create(OpCodes.Ldarg_0));
            il.InsertBefore(first, Instruction.Create(OpCodes.Ldarg_2));
            il.InsertBefore(first, Instruction.Create(OpCodes.Call, box));
            il.InsertBefore(first, Instruction.Create(OpCodes.Brfalse, first));
            il.InsertBefore(first, Instruction.Create(OpCodes.Ret));
            // Reuse the branch target at the start of the cooldown calculation,
            // so both the explicit velocity and the history path pass through it.
            il.InsertBefore(cooldown, Instruction.Create(OpCodes.Ldloc, local));
            il.InsertBefore(cooldown, Instruction.Create(OpCodes.Ldarg_2));
            il.InsertBefore(cooldown, Instruction.Create(OpCodes.Call, scale));
            il.InsertBefore(cooldown, Instruction.Create(OpCodes.Stloc, local));
            il.InsertBefore(cooldown, Instruction.Create(OpCodes.Ldarg_0));
        }
    }
}
