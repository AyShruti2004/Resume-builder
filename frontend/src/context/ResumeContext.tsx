import { useState, useContext, createContext, useEffect } from "react";
import axios from "axios";
import { useNavigate } from "react-router-dom";
import { toast } from "react-hot-toast";
import { getApiErrorMessage } from "../lib/http";
interface contextProp {
  user: { username: string } | null;
  setUser: React.Dispatch<React.SetStateAction<{ username: string } | null>>;
  ready: boolean;
  handleLogout: () => void;
}
const ResumeContext = createContext({} as contextProp);
const ResumeContextProvider = ({ children }: { children: React.ReactNode }) => {
  const [user, setUser] = useState<{ username: string } | null>(null);
  const [ready, setReady] = useState(false);
  const navigate = useNavigate();
  useEffect(() => {
    const fetchUser = async () => {
      if (!user) {
        try {
          const { data } = await axios.get("/profile");
          setUser(data);
        } catch (e) {
          console.log("Failed to fetch profile", e);
        } finally {
          setReady(true);
        }
      }
    };
    fetchUser();
  }, []);
  // console.log(user)
  const handleLogout = async () => {
    try{
      await axios.post("/logout");
      setUser(null);
      toast.success('Logged out Successfully')
      navigate("/");

    }catch(e){
      console.log('Failed to logout', e)
      toast.error(getApiErrorMessage(e) || 'Failed to logout')
    }
  };
  return (
    <ResumeContext.Provider value={{ user, setUser, ready, handleLogout }}>
      {children}
    </ResumeContext.Provider>
  );
};
export const useResumeContext = () => useContext(ResumeContext);
export default ResumeContextProvider;
