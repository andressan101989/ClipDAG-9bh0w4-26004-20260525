import { useEffect,useState } from 'react';
import { getPublishedReelPlayback,isPublishedReelLocator,isPublishedReelLocatorPath,type PublishedReelGrant } from '@/services/publishedReelPlayback';

type BoundGrant = { postId:string; viewerId:string; locator:string; grant:PublishedReelGrant };

/** Existing public HLS and image paths are untouched. A Reel with the special
 * persisted locator may only use a short-lived signed grant tied to its active
 * viewer, including an authorized follower viewing a private profile. */
export function usePublishedReelMedia(locator:string,postId:string,viewerId:string,isActive:boolean) {
  const [bound,setBound]=useState<BoundGrant|null>(null);
  const scheduled=isPublishedReelLocatorPath(locator);
  useEffect(()=>{
    let mounted=true;
    let timer:ReturnType<typeof setTimeout>|undefined;
    setBound(null);
    if(isActive&&viewerId&&isPublishedReelLocator(locator,postId)) {
      const load=async()=>{
        try {
          const grant=await getPublishedReelPlayback(postId,viewerId);
          if(!mounted)return;
          setBound({postId,viewerId,locator,grant});
          const remaining=Date.parse(grant.expiresAt)-Date.now();
          timer=setTimeout(()=>void load(),Math.max(1_000,remaining-30_000));
        } catch {
          if(mounted)setBound(null);
        }
      };
      void load();
    }
    return ()=>{
      mounted=false;
      if(timer)clearTimeout(timer);
    };
  },[isActive,locator,postId,viewerId]);

  const grant=isActive&&bound?.postId===postId&&bound.viewerId===viewerId&&bound.locator===locator
    &&Date.parse(bound.grant.expiresAt)>Date.now()?bound.grant:null;
  return {scheduled,grant};
}
