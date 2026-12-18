using System.Collections.Generic;
using System.Linq;
using Mono.Cecil;
using Mono.Cecil.Cil;

namespace Recharge.Patcher
{
    public static partial class Patcher
    {
        private static void PatchBoxSurface(ModuleDefinition module, TypeReference bootstrap, string loaderPath)
        {
            using var loader = ModuleDefinition.ReadModule(loaderPath);
            if (loader.GetType(BootstrapType)?.Methods.Any(m => m.Name == "NativeBoxSurface" && m.IsPublic && m.IsStatic) != true) return;
            var movement = module.GetType("Movement");
            var update = movement?.Methods.FirstOrDefault(m => m.Name == "FixedUpdate" && m.HasBody && !m.IsStatic && !m.HasParameters);
            var solid = movement?.Methods.FirstOrDefault(m => m.Name == "touchedSolidGround" && m.HasBody && !m.IsStatic && m.Parameters.Count == 1);
            var jump = movement?.Methods.FirstOrDefault(m => m.Name == "CheckForSuperJump" && m.HasBody && !m.IsStatic);
            if (movement == null || update == null || solid == null || jump == null) return;

            // Find the actual raycast selected for ground or wall contact.
            // Both the metal and moss branches are still the game's own code.
            var sites = new List<(Instruction compare, VariableDefinition hit, MethodReference getter, OpCode standing)>();
            foreach (var i in update.Body.Instructions)
            {
                if (i.OpCode != OpCodes.Callvirt || i.Operand is not MethodReference compare || compare.Name != "CompareTag"
                    || i.Previous?.OpCode != OpCodes.Ldstr || (string)i.Previous.Operand != "Ground") continue;
                var get = i.Previous.Previous;
                var load = get?.Previous;
                if (get?.Operand is not MethodReference getter || getter.Name != "get_collider"
                    || load?.Operand is not VariableDefinition hit || hit.VariableType.FullName != "UnityEngine.RaycastHit2D"
                    || (load.OpCode != OpCodes.Ldloca && load.OpCode != OpCodes.Ldloca_S)) return;
                var branch = i.Next;
                if ((branch.OpCode != OpCodes.Brfalse && branch.OpCode != OpCodes.Brfalse_S) || branch.Operand is not Instruction moss
                    || moss.OpCode != OpCodes.Ldarg_0 || moss.Next == null
                    || (moss.Next.OpCode != OpCodes.Ldc_I4_0 && moss.Next.OpCode != OpCodes.Ldc_I4_1)
                    || moss.Next.Next?.Operand is not MethodReference contact || contact.Name != "touchedMossyGround") return;
                sites.Add((i, hit, getter, moss.Next.OpCode));
            }
            if (sites.Count == 0 || sites.Count != update.Body.Instructions.Count(i => i.Operand is MethodReference m && m.Name == "touchedMossyGround")) return;

            var refills = AbilityRefills(solid);
            var jumpRefills = AbilityRefills(jump);
            if (refills.Length != 3 || jumpRefills.Length != 1 || refills[0].Next != refills[1].Previous.Previous.Previous
                || refills[1].Next != refills[2].Previous.Previous.Previous) return;

            var nonRefilling = new FieldDefinition("rechargeNonRefillingBox", FieldAttributes.Private, module.TypeSystem.Boolean);
            movement.Fields.Add(nonRefilling);
            var hook = Hook(module, bootstrap, "NativeBoxSurface", module.TypeSystem.Boolean);
            hook.Parameters.Add(new ParameterDefinition(movement));
            hook.Parameters.Add(new ParameterDefinition(sites[0].getter.ReturnType));
            hook.Parameters.Add(new ParameterDefinition(module.TypeSystem.Boolean));
            hook.Parameters.Add(new ParameterDefinition(module.TypeSystem.Boolean));
            ExpandShortBranches(update);
            var il = update.Body.GetILProcessor();
            foreach (var (compare, hit, getter, standing) in sites)
            {
                // Keep the native Ground tag result on the stack, then OR in
                // the non-refilling box flag. A real moss surface stays moss.
                var after = compare.Next;
                il.InsertBefore(after, Instruction.Create(OpCodes.Ldarg_0));
                il.InsertBefore(after, Instruction.Create(OpCodes.Ldarg_0));
                il.InsertBefore(after, Instruction.Create(OpCodes.Ldloca, hit));
                il.InsertBefore(after, Instruction.Create(OpCodes.Call, getter));
                il.InsertBefore(after, Instruction.Create(standing));
                il.InsertBefore(after, Instruction.Create(OpCodes.Ldarg_0));
                il.InsertBefore(after, Instruction.Create(OpCodes.Ldfld, nonRefilling));
                il.InsertBefore(after, Instruction.Create(OpCodes.Call, hook));
                il.InsertBefore(after, Instruction.Create(OpCodes.Stfld, nonRefilling));
                il.InsertBefore(after, Instruction.Create(OpCodes.Ldarg_0));
                il.InsertBefore(after, Instruction.Create(OpCodes.Ldfld, nonRefilling));
                il.InsertBefore(after, Instruction.Create(OpCodes.Or));
            }
            // Metal landing and wall effects are independent of recharge.
            // Super jumps can also restore a dash from metal, so guard that write too.
            GuardRefill(solid, refills[0], refills[2], nonRefilling);
            GuardRefill(jump, jumpRefills[0], jumpRefills[0], nonRefilling);
        }

        private static Instruction[] AbilityRefills(MethodDefinition method)
        {
            return method.Body.Instructions.Where(i => i.OpCode == OpCodes.Stfld && i.Operand is FieldReference field
                && i.Previous?.Operand is FieldReference max && i.Previous.OpCode == OpCodes.Ldfld
                && i.Previous.Previous?.OpCode == OpCodes.Ldarg_0 && i.Previous.Previous.Previous?.OpCode == OpCodes.Ldarg_0
                && (field.Name, max.Name) is ("airJumpsLeft", "maxAirJumps") or ("airDashesLeft", "maxAirDashes") or ("wallJumpsLeft", "maxWallJumps")).ToArray();
        }

        private static void GuardRefill(MethodDefinition method, Instruction first, Instruction last, FieldReference nonRefilling)
        {
            ExpandShortBranches(method);
            var start = first.Previous.Previous.Previous;
            var il = method.Body.GetILProcessor();
            il.InsertBefore(start, Instruction.Create(OpCodes.Ldarg_0));
            il.InsertBefore(start, Instruction.Create(OpCodes.Ldfld, nonRefilling));
            il.InsertBefore(start, Instruction.Create(OpCodes.Brtrue, last.Next));
        }
    }
}
