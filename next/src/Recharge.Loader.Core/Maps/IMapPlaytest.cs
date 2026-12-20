using System.Threading.Tasks;

namespace Recharge.Loader.Core.Maps
{
    /// <summary>Starts a fresh editor test in the running game, completing when the map is built.</summary>
    public interface IMapPlaytest
    {
        Task TestMapAsync(string mapId);
    }
}
