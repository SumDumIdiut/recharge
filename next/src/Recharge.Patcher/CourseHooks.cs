using System.Linq;
using Mono.Cecil;
using Mono.Cecil.Cil;

namespace Recharge.Patcher
{
    public static partial class Patcher
    {
        private static bool LoaderHasCourseHooks(string loaderPath)
        {
            using var loader = ModuleDefinition.ReadModule(loaderPath);
            var bootstrap = loader.GetType(BootstrapType);
            return bootstrap != null && new[] { "NativeCourseStopped", "NativeCheckpointEntered" }
                .All(name => bootstrap.Methods.Any(m => m.Name == name && m.IsPublic && m.IsStatic));
        }

        private static void PatchCourseHooks(ModuleDefinition module, TypeReference bootstrap)
        {
            var course = module.GetType("courseScript");
            var stop = course?.Methods.FirstOrDefault(m => m.Name == "stopTracking" && m.HasBody && !m.IsStatic
                && m.Parameters.Count == 2 && m.Parameters[0].ParameterType.FullName == "UnityEngine.GameObject"
                && m.Parameters[1].ParameterType.MetadataType == MetadataType.Boolean);
            var tracking = course?.Fields.FirstOrDefault(f => f.Name == "tracking" && f.FieldType.MetadataType == MetadataType.Boolean);
            var time = course?.Fields.FirstOrDefault(f => f.Name == "currentPathTime" && f.FieldType.MetadataType == MetadataType.Single);
            var checkpoint = module.GetType("checkpointScript");
            var enter = checkpoint?.Methods.FirstOrDefault(m => m.Name == "OnTriggerEnter2D" && m.HasBody && !m.IsStatic
                && m.Parameters.Count == 1 && m.Parameters[0].ParameterType.FullName == "UnityEngine.Collider2D");
            if (course == null || stop == null || tracking == null || time == null || checkpoint == null || enter == null)
                throw new PatcherException("shape: the native course or checkpoint hooks couldn't be found");

            var stopped = Hook(module, bootstrap, "NativeCourseStopped", module.TypeSystem.Void);
            stopped.Parameters.Add(new ParameterDefinition(course));
            stopped.Parameters.Add(new ParameterDefinition(stop.Parameters[0].ParameterType));
            stopped.Parameters.Add(new ParameterDefinition(stop.Parameters[1].ParameterType));
            stopped.Parameters.Add(new ParameterDefinition(time.FieldType));
            var reached = Hook(module, bootstrap, "NativeCheckpointEntered", module.TypeSystem.Void);
            reached.Parameters.Add(new ParameterDefinition(checkpoint));
            reached.Parameters.Add(new ParameterDefinition(enter.Parameters[0].ParameterType));

            // Read the timer before the game clears it. The game calls this on
            // cancelled runs too, so both finishes and aborts can clear the hits.
            var first = stop.Body.Instructions[0];
            var il = stop.Body.GetILProcessor();
            il.InsertBefore(first, Instruction.Create(OpCodes.Ldarg_0));
            il.InsertBefore(first, Instruction.Create(OpCodes.Ldfld, tracking));
            il.InsertBefore(first, Instruction.Create(OpCodes.Brfalse, first));
            il.InsertBefore(first, Instruction.Create(OpCodes.Ldarg_0));
            il.InsertBefore(first, Instruction.Create(OpCodes.Ldarg_1));
            il.InsertBefore(first, Instruction.Create(OpCodes.Ldarg_2));
            il.InsertBefore(first, Instruction.Create(OpCodes.Ldarg_0));
            il.InsertBefore(first, Instruction.Create(OpCodes.Ldfld, time));
            il.InsertBefore(first, Instruction.Create(OpCodes.Call, stopped));

            first = enter.Body.Instructions[0];
            il = enter.Body.GetILProcessor();
            il.InsertBefore(first, Instruction.Create(OpCodes.Ldarg_0));
            il.InsertBefore(first, Instruction.Create(OpCodes.Ldarg_1));
            il.InsertBefore(first, Instruction.Create(OpCodes.Call, reached));
        }
    }
}
